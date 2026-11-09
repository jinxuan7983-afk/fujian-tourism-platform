package cn.fujian.tourism.booking;

import cn.fujian.tourism.common.BusinessClock;
import java.util.UUID;
import org.slf4j.*;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;

@Service
public class OrderExpiryService {
    private static final Logger LOG=LoggerFactory.getLogger(OrderExpiryService.class);
    private final JdbcTemplate db;private final OrderService orders;private final BusinessClock clock;private final boolean enabled;
    public OrderExpiryService(JdbcTemplate db,OrderService orders,BusinessClock clock,@Value("${app.order-expiry-enabled:true}") boolean enabled){this.db=db;this.orders=orders;this.clock=clock;this.enabled=enabled;}
    @Scheduled(fixedDelayString="${app.order-expiry-delay-ms:60000}",initialDelayString="${app.order-expiry-initial-delay-ms:60000}")
    public void sweep(){if(!enabled)return;String previous=MDC.get("requestId");MDC.put("requestId","expiry-"+UUID.randomUUID());try{
        // 每单独立提交；以主键游标继续扫描，坏单不阻塞后续批次，下一轮仍会重试坏单。
        long after=0;for(int batch=0;batch<10;batch++){
            var candidates=db.queryForList("SELECT id,order_no FROM booking_order WHERE status='PENDING_PAYMENT' AND expires_at<=? AND id>? ORDER BY id LIMIT 100",clock.now(),after);
            if(candidates.isEmpty())break;for(var row:candidates){after=((Number)row.get("id")).longValue();try{orders.expireOne(row.get("order_no").toString());}catch(RuntimeException failure){LOG.warn("订单过期失败 orderNo={} requestId={}，下轮重试",row.get("order_no"),MDC.get("requestId"));}}if(candidates.size()<100)break;
        }
    }finally{if(previous==null)MDC.remove("requestId");else MDC.put("requestId",previous);}}
}
