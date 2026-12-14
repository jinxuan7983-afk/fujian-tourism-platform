package cn.fujian.tourism.booking;

import java.time.LocalDateTime;
import java.util.UUID;
import org.slf4j.MDC;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;

/** 状态事件与业务写入共用调用方事务，不独立提交。 */
@Component
public class OrderJournal {
    private final JdbcTemplate db;
    public OrderJournal(JdbcTemplate db){this.db=db;}
    public void write(long id,String before,String after,String action,String actor,Long subject,String reason,LocalDateTime now) {
        write(id,before,after,action,actor,subject,reason,now,0);
    }
    public void write(long id,String before,String after,String action,String actor,Long subject,String reason,LocalDateTime now,long refundAttempt) {
        String request=MDC.get("requestId");
        if(request==null)request=UUID.randomUUID().toString();
        db.update("INSERT INTO order_event(order_id,from_status,to_status,action,actor_type,actor_id,reason,request_id,created_at,refund_attempt) VALUES (?,?,?,?,?,?,?,?,?,?)",id,before,after,action,actor,subject,reason,request,now,refundAttempt);
    }
}
