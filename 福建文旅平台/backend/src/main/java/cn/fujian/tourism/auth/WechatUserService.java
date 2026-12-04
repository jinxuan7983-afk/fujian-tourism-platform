package cn.fujian.tourism.auth;

import cn.fujian.tourism.catalog.CatalogService;
import cn.fujian.tourism.common.*;
import cn.fujian.tourism.media.MediaService;
import jakarta.servlet.http.HttpServletRequest;
import java.util.*;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.support.TransactionTemplate;

@Service
public class WechatUserService {
    private final JdbcTemplate db;private final TransactionTemplate tx;private final WechatGateway gateway;private final AuthService auth;private final MediaService media;
    public WechatUserService(JdbcTemplate db,TransactionTemplate tx,WechatGateway gateway,AuthService auth,MediaService media){this.db=db;this.tx=tx;this.gateway=gateway;this.auth=auth;this.media=media;}
    public Map<String,Object> login(String code) {
        // 外部网络调用在数据库事务之外；唯一键及upsert行锁串行化同一openid的首次登录。
        String openid=gateway.exchange(code);
        return tx.execute(status->{
            db.update("INSERT INTO app_user(openid,nickname,created_at,updated_at) VALUES (?,'游客',?,?) ON DUPLICATE KEY UPDATE id=LAST_INSERT_ID(id)",openid,Api.now(),Api.now());
            var user=db.queryForMap("SELECT * FROM app_user WHERE openid=? FOR UPDATE",openid);
            if(!"ENABLED".equals(user.get("status")))throw new Problem(403,"ACCOUNT_DISABLED","账号已停用");
            long id=AuthService.id(user);
            db.update("UPDATE app_user SET last_login_at=?,updated_at=?,version=version+1 WHERE id=?",Api.now(),Api.now(),id);
            return auth.userSession(id,profile(user));
        });
    }
    public Map<String,Object> me(HttpServletRequest request){return profile(auth.user(request));}
    public Map<String,Object> update(HttpServletRequest request,String nickname,String avatarAssetId) {
        if(nickname==null && avatarAssetId==null)throw Problem.invalid("至少填写昵称或头像");
        if(nickname!=null && (nickname.isBlank() || nickname.length()>32 || nickname.chars().anyMatch(Character::isISOControl)))throw Problem.invalid("昵称须为1至32个字符，不能含控制字符");
        Long avatar=avatarAssetId==null?null:CatalogService.id(avatarAssetId);
        return tx.execute(status->{
            var identity=auth.user(request);long id=AuthService.id(identity);
            var user=db.queryForMap("SELECT * FROM app_user WHERE id=? FOR UPDATE",id);
            if(!"ENABLED".equals(user.get("status")))throw new Problem(403,"ACCOUNT_DISABLED","账号已停用");
            if(db.queryForList("SELECT id FROM auth_session WHERE id=? AND revoked_at IS NULL AND expires_at>? FOR UPDATE",identity.get("session_id"),Api.now()).isEmpty())throw new Problem(401,"UNAUTHENTICATED","请重新登录");
            Number previousAvatar=(Number)user.get("avatar_asset_id");
            if(avatar!=null){media.checkUserAvatar(avatar,id);db.update("UPDATE file_asset SET status='ACTIVE',updated_at=?,version=version+1 WHERE id=?",Api.now(),avatar);user.put("avatar_asset_id",avatar);}
            if(nickname!=null)user.put("nickname",nickname.trim());
            db.update("UPDATE app_user SET nickname=?,avatar_asset_id=?,updated_at=?,version=version+1 WHERE id=?",user.get("nickname"),user.get("avatar_asset_id"),Api.now(),id);
            if (avatar != null && previousAvatar != null && previousAvatar.longValue() != avatar.longValue()) {
                db.update("""
                    UPDATE file_asset SET status='DELETED',updated_at=?,version=version+1
                    WHERE id=? AND owner_type='USER' AND owner_user_id=? AND purpose='AVATAR' AND status='ACTIVE'
                      AND NOT EXISTS (SELECT 1 FROM app_user WHERE avatar_asset_id=?)
                    """, Api.now(), previousAvatar, id, previousAvatar);
            }
            return profile(user);
        });
    }
    private Map<String,Object> profile(Map<String,Object> user) {
        Map<String,Object> result=new LinkedHashMap<>();result.put("id",user.get("id").toString());result.put("nickname",user.get("nickname"));result.put("status",user.get("status"));
        Object avatar=user.get("avatar_asset_id");
        result.put("avatarUrl",avatar==null?null:media.link(((Number)avatar).longValue(),"PRIVATE_USER",AuthService.id(user),0));return result;
    }
}
