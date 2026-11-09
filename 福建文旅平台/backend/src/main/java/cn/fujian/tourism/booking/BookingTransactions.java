package cn.fujian.tourism.booking;

import cn.fujian.tourism.common.Problem;
import java.util.Map;
import java.util.function.Supplier;
import org.springframework.dao.TransientDataAccessException;
import org.springframework.stereotype.Component;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.core.ConnectionCallback;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.support.TransactionTemplate;

@Component
public class BookingTransactions {
    private final TransactionTemplate tx;
    private final JdbcTemplate db;
    public BookingTransactions(TransactionTemplate existing,JdbcTemplate db) {
        this.db=db;
        tx=new TransactionTemplate(existing.getTransactionManager());
        tx.setIsolationLevel(TransactionDefinition.ISOLATION_READ_COMMITTED);
        tx.setPropagationBehavior(TransactionDefinition.PROPAGATION_REQUIRES_NEW);
        tx.setTimeout(15);
    }
    public <T> T run(Supplier<T> work) {
        for(int attempt=0;attempt<3;attempt++) {
            try { return tx.execute(status->{
                // Flex事务管理器不应用Spring的isolation属性。通过同一Flex连接显式设置，
                // 必须在首次业务SQL之前；Hikari在归还连接时恢复其默认隔离级别。
                db.execute((ConnectionCallback<Void>)connection->{connection.setTransactionIsolation(java.sql.Connection.TRANSACTION_READ_COMMITTED);return null;});
                return work.get();
            }); }
            catch(TransientDataAccessException conflict) {
                if(attempt==2)throw new Problem(503,"RETRY_LATER","操作冲突，请稍后重试",Map.of("retryAfterSeconds",1));
                try { Thread.sleep(10L*(attempt+1)); }
                catch(InterruptedException interrupted) {Thread.currentThread().interrupt();throw new Problem(503,"RETRY_LATER","请稍后重试",Map.of("retryAfterSeconds",1));}
            }
        }
        throw new IllegalStateException("Unreachable retry state");
    }
}
