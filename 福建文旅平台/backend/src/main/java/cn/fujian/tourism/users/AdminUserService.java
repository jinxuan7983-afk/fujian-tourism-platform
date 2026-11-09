package cn.fujian.tourism.users;

import cn.fujian.tourism.catalog.CatalogService;
import cn.fujian.tourism.common.*;
import cn.fujian.tourism.media.MediaService;
import jakarta.validation.constraints.*;
import java.util.*;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

@Service
public class AdminUserService {
    private final JdbcTemplate db;private final MediaService media;private final Audit audit;
    public AdminUserService(JdbcTemplate db,MediaService media,Audit audit){this.db=db;this.media=media;this.audit=audit;}
    public record StatusWrite(@NotNull @Min(1) Integer version,@NotBlank @Pattern(regexp="ENABLED|DISABLED") String status,@Size(max=255) String reason) {}

    public Map<String,Object> list(long admin,int page,int size,String keyword,String status) {
        if(page<1 || page>100000 || size<1 || size>50)throw Problem.invalid("分页参数不正确");
        if(keyword.length()>50)throw Problem.invalid("关键词最多50个字符");
        if(!status.isEmpty() && !Set.of("ENABLED","DISABLED").contains(status))throw Problem.invalid("用户状态不正确");
        String where=" WHERE 1=1";var args=new ArrayList<Object>();
        if(!keyword.isBlank()){where+=" AND nickname LIKE ? ESCAPE '!'";args.add("%"+keyword.trim().replace("!","!!").replace("%","!%").replace("_","!_")+"%");}
        if(!status.isEmpty()){where+=" AND status=?";args.add(status);}
        long total=db.queryForObject("SELECT COUNT(*) FROM app_user"+where,Long.class,args.toArray());
        args.add(size);args.add((page-1)*size);
        var items=db.queryForList("SELECT id,nickname,avatar_asset_id,status,created_at,last_login_at,version FROM app_user"+where+" ORDER BY created_at DESC,id DESC LIMIT ? OFFSET ?",args.toArray()).stream().map(row->view(row,admin)).toList();
        return Map.of("items",items,"total",total,"page",page,"size",size);
    }
    public Map<String,Object> detail(String id,long admin){return detail(row(CatalogService.id(id),false),admin);}
    private Map<String,Object> row(long id,boolean lock) {
        var rows=db.queryForList("SELECT id,nickname,avatar_asset_id,status,created_at,last_login_at,version FROM app_user WHERE id=?"+(lock?" FOR UPDATE":""),id);
        if(rows.isEmpty())throw Problem.missing();return rows.get(0);
    }
    private Map<String,Object> view(Map<String,Object> row,long admin) {
        var result=new LinkedHashMap<String,Object>();result.put("id",row.get("id").toString());result.put("nickname",row.get("nickname"));
        Object avatar=row.get("avatar_asset_id");result.put("avatarUrl",avatar==null?null:media.link(((Number)avatar).longValue(),"PRIVATE",admin,0));
        result.put("status",row.get("status"));result.put("createdAt",Api.date(row.get("created_at")));result.put("lastLoginAt",Api.date(row.get("last_login_at")));result.put("version",row.get("version"));return result;
    }
    private Map<String,Object> detail(Map<String,Object> row,long admin) {
        var result=view(row,admin);
        long user=((Number)row.get("id")).longValue();
        result.put("orderCount",historyCount("booking_order",user));result.put("noteCount",historyCount("travel_note",user));return result;
    }
    private long historyCount(String table,long user) {
        // 模块迁移前不存在记录；迁移后自动按持久用户关联计数，包括保留的历史状态。
        if(db.queryForObject("SELECT COUNT(*) FROM information_schema.tables WHERE table_schema=DATABASE() AND table_name=?",Integer.class,table)==0)return 0;
        return db.queryForObject("SELECT COUNT(*) FROM "+table+" WHERE user_id=?",Long.class,user);
    }
    @Transactional public Map<String,Object> status(String id,StatusWrite in,long admin) {
        long key=CatalogService.id(id);
        String reason=in.reason()==null?null:in.reason().trim();
        if("DISABLED".equals(in.status()) && (reason==null || reason.isBlank()))throw Problem.invalid("禁用用户时请填写原因");
        if(reason!=null && reason.chars().anyMatch(Character::isISOControl))throw Problem.invalid("原因不能含控制字符");
        // 与微信登录、资料更新统一先锁用户行，再改会话，避免禁用后并发登录留下有效会话。
        var current=row(key,true);int version=((Number)current.get("version")).intValue();
        if(in.version()!=version)throw new Problem(409,"VERSION_CONFLICT","用户信息已更新，请刷新后重试",Map.of("currentVersion",version));
        if(in.status().equals(current.get("status")))return detail(current,admin);
        var now=Api.now();
        db.update("UPDATE app_user SET status=?,updated_at=?,version=version+1 WHERE id=?",in.status(),now,key);
        int revoked=0;
        if("DISABLED".equals(in.status()))revoked=db.update("UPDATE auth_session SET revoked_at=?,updated_at=?,version=version+1 WHERE user_id=? AND subject_type='USER' AND revoked_at IS NULL",now,now,key);
        audit.write(admin,"USER_STATUS","APP_USER",Long.toString(key),Map.of("status",current.get("status"),"version",version),Map.of("status",in.status(),"version",version+1,"sessionsRevoked",revoked),reason);
        current.put("status",in.status());current.put("version",version+1);return detail(current,admin);
    }
}
