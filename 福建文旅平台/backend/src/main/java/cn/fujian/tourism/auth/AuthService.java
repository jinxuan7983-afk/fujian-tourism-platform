package cn.fujian.tourism.auth;

import cn.fujian.tourism.common.*;
import jakarta.servlet.http.HttpServletRequest;
import java.nio.charset.StandardCharsets;
import java.security.*;
import java.util.*;
import java.time.*;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.security.crypto.bcrypt.BCryptPasswordEncoder;
import org.springframework.stereotype.Service;
import org.springframework.transaction.support.TransactionTemplate;

@Service
public class AuthService {
    private final JdbcTemplate db;
    private final TransactionTemplate tx;
    private final Audit audit;
    private final BCryptPasswordEncoder passwords=new BCryptPasswordEncoder();
    private final String dummyHash=passwords.encode(UUID.randomUUID().toString());
    public AuthService(JdbcTemplate db, TransactionTemplate tx, Audit audit) { this.db=db; this.tx=tx; this.audit=audit; }
    public String hashPassword(String value) { return passwords.encode(value); }
    public static String sha(byte[] data) {
        try { return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(data)); }
        catch (NoSuchAlgorithmException e) { throw new IllegalStateException(e); }
    }
    private static String digest(String token) { return sha(token.getBytes(StandardCharsets.UTF_8)); }
    public Map<String,Object> login(String username, String password) {
        validatePasswordBytes(password);
        Object result=tx.execute(status->{
            var rows=db.queryForList("SELECT * FROM admin_user WHERE username=? FOR UPDATE", username.trim().toLowerCase(Locale.ROOT));
            if(rows.isEmpty()) { passwords.matches(password,dummyHash); return new Problem(401,"UNAUTHENTICATED","账号或密码不正确"); }
            var a=rows.get(0); long id=((Number)a.get("id")).longValue();
            var locked=a.get("locked_until");
            LocalDateTime lockedUntil=locked instanceof LocalDateTime value?value:locked instanceof java.sql.Timestamp value?value.toLocalDateTime():null;
            if(lockedUntil!=null && lockedUntil.isAfter(Api.now())) return new Problem(429,"RATE_LIMITED","登录暂时锁定，请稍后再试");
            boolean matches=passwords.matches(password,(String)a.get("password_hash"));
            if(!matches || !"ENABLED".equals(a.get("status"))) {
                int attempts=((Number)a.get("failed_attempts")).intValue()+1;
                if(locked!=null) attempts=1;
                db.update("UPDATE admin_user SET failed_attempts=?,locked_until=?,updated_at=?,version=version+1 WHERE id=?",attempts,attempts>=5?Api.now().plusMinutes(15):null,Api.now(),id);
                return new Problem(attempts>=5?429:401,attempts>=5?"RATE_LIMITED":"UNAUTHENTICATED",attempts>=5?"登录暂时锁定，请稍后再试":"账号或密码不正确");
            }
            byte[] bytes=new byte[32];new SecureRandom().nextBytes(bytes);
            String token=Base64.getUrlEncoder().withoutPadding().encodeToString(bytes);var until=Api.now().plusHours(8);
            db.update("INSERT INTO auth_session(token_hash,subject_type,admin_id,expires_at,created_at,updated_at) VALUES (?,'ADMIN',?,?,?,?)",digest(token),id,until,Api.now(),Api.now());
            db.update("UPDATE admin_user SET failed_attempts=0,locked_until=NULL,last_login_at=?,updated_at=?,version=version+1 WHERE id=?",Api.now(),Api.now(),id);
            return Map.of("token",token,"expiresAt",until.atZone(Api.ZONE).toOffsetDateTime().toString(),"subjectType","ADMIN","profile",profile(a));
        });
        if(result instanceof Problem e) throw e;
        @SuppressWarnings("unchecked") var map=(Map<String,Object>)result;return map;
    }
    public Map<String,Object> admin(HttpServletRequest request) {
        return require(request,"ADMIN").account();
    }
    public Map<String,Object> user(HttpServletRequest request) {return require(request,"USER").account();}
    public record Identity(String type,Map<String,Object> account) {public long id(){return AuthService.id(account);}}
    public Identity identity(HttpServletRequest request) {
        var sessions=db.queryForList("SELECT * FROM auth_session WHERE token_hash=? AND expires_at>?",digest(token(request)),Api.now());
        if(sessions.isEmpty())throw new Problem(401,"UNAUTHENTICATED","请重新登录");
        var session=sessions.get(0);String type=session.get("subject_type").toString();
        String table="ADMIN".equals(type)?"admin_user":"app_user";
        Object subject=session.get("ADMIN".equals(type)?"admin_id":"user_id");
        var rows=db.queryForList("SELECT * FROM "+table+" WHERE id=?",subject);
        if(rows.isEmpty())throw new Problem(401,"UNAUTHENTICATED","请重新登录");
        var account=rows.get(0);
        if(!"ENABLED".equals(account.get("status")))throw new Problem(403,"ACCOUNT_DISABLED","账号已停用");
        // 保留已撤销会话记录，禁用期间明确返回ACCOUNT_DISABLED；重新启用也不会恢复旧会话。
        if(session.get("revoked_at")!=null)throw new Problem(401,"UNAUTHENTICATED","请重新登录");
        account.put("session_id",session.get("id"));return new Identity(type,account);
    }
    private Identity require(HttpServletRequest request,String type) {
        var identity=identity(request);
        if(!type.equals(identity.type()))throw new Problem(403,"FORBIDDEN","当前身份无权访问");
        return identity;
    }
    public void validateOptional(HttpServletRequest request) { if(request.getHeader("Authorization")!=null) identity(request); }
    /** 公开接口的可选普通用户：无令牌或管理员令牌都按游客处理，不阻断公开浏览。 */
    public Long optionalUser(HttpServletRequest request) {
        if(request.getHeader("Authorization")==null)return null;
        var identity=identity(request);
        return "USER".equals(identity.type())?identity.id():null;
    }
    public Map<String,Object> userSession(long userId,Map<String,Object> profile) {
        byte[] bytes=new byte[32];new SecureRandom().nextBytes(bytes);
        String token=Base64.getUrlEncoder().withoutPadding().encodeToString(bytes);var until=Api.now().plusDays(7);
        db.update("INSERT INTO auth_session(token_hash,subject_type,user_id,expires_at,created_at,updated_at) VALUES (?,'USER',?,?,?,?)",digest(token),userId,until,Api.now(),Api.now());
        return Map.of("token",token,"expiresAt",until.atZone(Api.ZONE).toOffsetDateTime().toString(),"subjectType","USER","profile",profile);
    }
    public static long id(Map<String,Object> a) { return ((Number)a.get("id")).longValue(); }
    public static Map<String,Object> profile(Map<String,Object> a) { return Map.of("id",a.get("id").toString(),"username",a.get("username"),"displayName",a.get("display_name"),"status",a.get("status")); }
    public void logout(HttpServletRequest request) {
        logout(request,"ADMIN");
    }
    public void logout(HttpServletRequest request,String type) {
        String hash=digest(token(request));
        var rows=db.queryForList("SELECT subject_type FROM auth_session WHERE token_hash=?",hash);
        if(!rows.isEmpty() && !type.equals(rows.get(0).get("subject_type")))throw new Problem(403,"FORBIDDEN","当前身份无权访问");
        db.update("UPDATE auth_session SET revoked_at=?,updated_at=?,version=version+1 WHERE token_hash=? AND subject_type=? AND revoked_at IS NULL",Api.now(),Api.now(),hash,type);
    }
    public void changePassword(HttpServletRequest request, String oldPassword, String newPassword) {
        validatePasswordBytes(oldPassword);
        validatePasswordBytes(newPassword);
        if(newPassword.length()<8 || !newPassword.matches("(?s).*[A-Za-z].*") || !newPassword.matches("(?s).*[0-9].*") || newPassword.chars().anyMatch(Character::isISOControl)) {
            throw Problem.invalid("新密码至少8个字符，须同时包含字母和数字，不能含控制字符");
        }
        Object result=tx.execute(status->{
            var identity=admin(request);long adminId=id(identity);
            // 与登录保持相同锁顺序：先管理员行，再会话。并发改密在取锁后重新校验会话。
            var account=db.queryForMap("SELECT * FROM admin_user WHERE id=? FOR UPDATE",adminId);
            var sessions=db.queryForList("SELECT id FROM auth_session WHERE id=? AND admin_id=? AND token_hash=? AND subject_type='ADMIN' AND revoked_at IS NULL AND expires_at>? FOR UPDATE",identity.get("session_id"),adminId,digest(token(request)),Api.now());
            if(sessions.isEmpty()) return new Problem(401,"UNAUTHENTICATED","请重新登录");
            if(!"ENABLED".equals(account.get("status"))) return new Problem(403,"ACCOUNT_DISABLED","账号已停用");
            var locked=account.get("locked_until");
            LocalDateTime lockedUntil=locked instanceof LocalDateTime value?value:locked instanceof java.sql.Timestamp value?value.toLocalDateTime():null;
            if(lockedUntil!=null && lockedUntil.isAfter(Api.now())) return new Problem(429,"RATE_LIMITED","认证暂时锁定，请稍后再试");
            String currentHash=(String)account.get("password_hash");
            if(!passwords.matches(oldPassword,currentHash)) {
                int attempts=lockedUntil!=null?1:((Number)account.get("failed_attempts")).intValue()+1;
                db.update("UPDATE admin_user SET failed_attempts=?,locked_until=?,updated_at=?,version=version+1 WHERE id=?",attempts,attempts>=5?Api.now().plusMinutes(15):null,Api.now(),adminId);
                return new Problem(attempts>=5?429:400,attempts>=5?"RATE_LIMITED":"INVALID_ARGUMENT",attempts>=5?"认证暂时锁定，请稍后再试":"原密码不正确");
            }
            if(passwords.matches(newPassword,currentHash)) return Problem.invalid("新密码不能与原密码相同");
            var now=Api.now();
            db.update("UPDATE admin_user SET password_hash=?,failed_attempts=0,locked_until=NULL,updated_at=?,version=version+1 WHERE id=?",passwords.encode(newPassword),now,adminId);
            int revoked=db.update("UPDATE auth_session SET revoked_at=?,updated_at=?,version=version+1 WHERE admin_id=? AND subject_type='ADMIN' AND revoked_at IS NULL",now,now,adminId);
            audit.write(adminId,"CHANGE_PASSWORD","ADMIN_USER",Long.toString(adminId),null,Map.of("passwordChanged",true,"sessionsRevoked",revoked),null);
            return Boolean.TRUE;
        });
        if(result instanceof Problem problem) throw problem;
    }
    private static void validatePasswordBytes(String password) {
        if(password.getBytes(StandardCharsets.UTF_8).length>72) throw Problem.invalid("密码过长，请缩短后重试");
    }
    private String token(HttpServletRequest r) {
        String header=r.getHeader("Authorization");
        if(header==null || !header.startsWith("Bearer ") || header.length()>200) throw new Problem(401,"UNAUTHENTICATED","请先登录");
        return header.substring(7);
    }
}
