package cn.fujian.tourism.behavior;

import cn.fujian.tourism.auth.AuthService;
import cn.fujian.tourism.catalog.CatalogService;
import cn.fujian.tourism.common.*;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.validation.constraints.*;
import java.nio.charset.StandardCharsets;
import java.time.temporal.ChronoUnit;
import java.util.*;
import org.springframework.dao.*;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.support.TransactionTemplate;

@Service
public class BehaviorService {
    public record Write(@NotBlank String eventId,@NotBlank @Pattern(regexp="SPOT|ARTICLE|ACTIVITY|NOTE") String targetType,@NotBlank String targetId,String visitorKey,@NotBlank @Pattern(regexp="VIEW") String eventType) {}
    private final JdbcTemplate db;private final TransactionTemplate tx;private final AuthService auth;private final BusinessClock clock;
    public BehaviorService(JdbcTemplate db,TransactionTemplate tx,AuthService auth,BusinessClock clock){this.db=db;this.tx=tx;this.auth=auth;this.clock=clock;}
    private static String uuid(String input){if(input==null || !input.matches("[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}"))throw Problem.invalid("事件编号与访客编号须为UUID");return UUID.fromString(input).toString();}
    public Map<String,Object> record(Write in,HttpServletRequest request){
        String event=uuid(in.eventId());long target=CatalogService.id(in.targetId());
        Long user=null;String visitor=null;
        if(request.getHeader("Authorization")!=null){var identity=auth.identity(request);if(!identity.type().equals("USER"))throw new Problem(403,"FORBIDDEN","请使用游客身份记录浏览");user=identity.id();}
        else visitor=uuid(in.visitorKey());
        final Long userId=user;final String visitorId=visitor;
        for(int attempt=0;attempt<3;attempt++)try {
            return tx.execute(status->{
                if(userId!=null){var rows=db.queryForList("SELECT status FROM app_user WHERE id=? FOR SHARE",userId);if(rows.isEmpty() || !"ENABLED".equals(rows.get(0).get("status")))throw new Problem(403,"ACCOUNT_DISABLED","账号已停用");auth.user(request);}
                var receipt=db.queryForList("SELECT user_id,visitor_key,target_type,target_id,event_type FROM user_behavior WHERE event_id=?",event);
                if(!receipt.isEmpty()){
                    var old=receipt.get(0);Long oldUser=old.get("user_id")==null?null:((Number)old.get("user_id")).longValue();
                    if(!Objects.equals(oldUser,userId) || !Objects.equals(old.get("visitor_key"),visitorId) || !old.get("target_type").equals(in.targetType()) || ((Number)old.get("target_id")).longValue()!=target || !old.get("event_type").equals(in.eventType()))throw new Problem(409,"IDEMPOTENCY_CONFLICT","同一事件编号不能用于其他浏览动作");
                    return Map.<String,Object>of("accepted",true,"recorded",false);
                }
                String table=switch(in.targetType()){case "SPOT"->"scenic_spot";case "ARTICLE"->"article";case "ACTIVITY"->"activity";case "NOTE"->"travel_note";default->throw Problem.invalid("浏览对象类型不正确");};
                if(db.queryForList("SELECT id FROM "+table+" WHERE id=? AND status='PUBLISHED' FOR SHARE",target).isEmpty())throw Problem.missing();
                var now=clock.now();String subject=userId==null?"VISITOR:"+visitorId:"USER:"+userId;
                String key=AuthService.sha((subject+":"+in.targetType()+":"+target+":"+now.truncatedTo(ChronoUnit.MINUTES)).getBytes(StandardCharsets.UTF_8));
                boolean recorded=db.queryForObject("SELECT COUNT(*) FROM user_behavior WHERE dedupe_key=?",Integer.class,key)==0;
                db.update("INSERT INTO user_behavior(event_id,user_id,visitor_key,target_type,target_id,event_type,dedupe_key,created_at) VALUES (?,?,?,?,?,'VIEW',?,?)",event,userId,visitorId,in.targetType(),target,recorded?key:null,now);
                return Map.<String,Object>of("accepted",true,"recorded",recorded);
            });
        } catch(DuplicateKeyException | PessimisticLockingFailureException race){if(attempt==2)throw new Problem(503,"RETRY_LATER","浏览记录暂时冲突，请稍后使用原事件编号重试",Map.of("retryAfterSeconds",1));}
        throw new IllegalStateException("unreachable");
    }
}
