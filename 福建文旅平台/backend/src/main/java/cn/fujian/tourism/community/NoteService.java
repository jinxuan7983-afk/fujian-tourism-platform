package cn.fujian.tourism.community;

import cn.fujian.tourism.auth.AuthService;
import cn.fujian.tourism.catalog.CatalogService;
import cn.fujian.tourism.common.*;
import cn.fujian.tourism.media.MediaService;
import jakarta.validation.constraints.*;
import java.time.LocalDateTime;
import java.util.*;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * M5 社区：游记草稿/提交/审核、评论、点赞、景点收藏。
 * 规则依据 04 数据库设计 8/9 节、05 接口设计 U25-U39/A51-A57、06 详细设计第 7 节。
 */
@Service
public class NoteService {
    private final JdbcTemplate db;private final MediaService media;private final Audit audit;private final AuthService auth;
    public NoteService(JdbcTemplate db,MediaService media,Audit audit,AuthService auth){this.db=db;this.media=media;this.audit=audit;this.auth=auth;}

    public record NoteWrite(@Size(max=60) String title,@Size(max=10000) String content,String scenicId,@NotNull @Size(max=9) List<String> imageAssetIds,@Min(1) Integer version) {}
    public record SubmitWrite(@NotNull @Min(1) Integer version) {}
    public record VersionWrite(@NotNull @Min(1) Integer version) {}
    public record LikeWrite(@NotNull Boolean liked) {}
    public record CommentWrite(@NotBlank @Size(max=500) String content) {}
    public record ReviewWrite(@NotNull @Min(1) Integer version,@NotBlank @Pattern(regexp="APPROVE|REJECT") String decision,@Size(max=255) String reason) {}
    public record HideWrite(@NotNull @Min(1) Integer version,@NotBlank @Size(max=255) String reason) {}
    public record FavoriteWrite(@NotNull Boolean favorite) {}

    private static final Set<String> NOTE_STATUS=Set.of("DRAFT","PENDING","PUBLISHED","REJECTED","HIDDEN","DELETED");
    private static final Set<String> COMMENT_STATUS=Set.of("PENDING","PUBLISHED","REJECTED","HIDDEN","DELETED");

    private static void page(int page,int size){
        if(page<1 || page>100000 || size<1 || size>50)throw Problem.invalid("分页参数不正确");
    }
    private static String text(String value){return value==null?"":value.strip();}
    private static String excerpt(String content){
        String flat=content.replaceAll("\\s+"," ").strip();
        return flat.length()<=120?flat:flat.substring(0,120)+"…";
    }
    private static String reason(String value){
        String text=text(value);
        if(text.isEmpty()||text.length()>255)throw Problem.invalid("请填写1至255个字符的原因");
        if(text.chars().anyMatch(Character::isISOControl))throw Problem.invalid("原因不能含控制字符");
        return text;
    }
    private static int version(Integer value){
        if(value==null||value<1)throw Problem.invalid("版本号不正确");
        return value;
    }
    private static long count(Map<String,Object> row,String key){
        Object value=row.get(key);return value==null?0:((Number)value).longValue();
    }
    // 公开接口可选会话：带 Authorization 时必须是有效普通用户，管理员令牌不能当作用户身份。
    public Long viewer(jakarta.servlet.http.HttpServletRequest request) {
        if(request.getHeader("Authorization")==null)return null;
        var identity=auth.identity(request);
        if(!"USER".equals(identity.type()))throw new Problem(403,"FORBIDDEN","请使用游客身份访问社区");
        return identity.id();
    }

    private static final String CARD_SELECT="""
        SELECT n.*,u.nickname,u.avatar_asset_id,
          (SELECT COUNT(*) FROM note_like l WHERE l.note_id=n.id) AS like_count,
          (SELECT COUNT(*) FROM note_comment c WHERE c.note_id=n.id AND c.status='PUBLISHED') AS comment_count,
          (SELECT ni.asset_id FROM note_image ni WHERE ni.note_id=n.id ORDER BY ni.sort_order LIMIT 1) AS cover_asset,
          (SELECT COUNT(*) FROM note_like l WHERE l.note_id=n.id AND l.user_id=?) AS liked
        FROM travel_note n JOIN app_user u ON u.id=n.user_id
        """;

    public Map<String,Object> publicList(Long viewer,int page,int size,String scenicId) {
        page(page,size);Long spot=scenicId==null||scenicId.isBlank()?null:CatalogService.id(scenicId);
        String where=" WHERE n.status='PUBLISHED'"+(spot==null?"":" AND n.scenic_id=?");
        var countArgs=new ArrayList<Object>();if(spot!=null)countArgs.add(spot);
        long total=db.queryForObject("SELECT COUNT(*) FROM travel_note n"+where,Long.class,countArgs.toArray());
        var args=new ArrayList<Object>();args.add(viewer==null?0L:viewer);args.addAll(countArgs);args.add(size);args.add((page-1)*size);
        var items=db.queryForList(CARD_SELECT+where+" ORDER BY n.published_at DESC,n.id DESC LIMIT ? OFFSET ?",args.toArray()).stream().map(row->view(row,viewer,false)).toList();
        return Map.of("items",items,"total",total,"page",page,"size",size);
    }

    public Map<String,Object> publicDetail(String noteId,Long viewer) {
        long id=CatalogService.id(noteId);
        var rows=db.queryForList(CARD_SELECT+" WHERE n.id=? AND n.status='PUBLISHED'",viewer==null?0L:viewer,id);
        if(rows.isEmpty())throw Problem.missing();
        return view(rows.get(0),viewer,true);
    }

    public Map<String,Object> mine(long user,int page,int size,String status) {
        page(page,size);
        if(!status.isBlank()&&!NOTE_STATUS.contains(status))throw Problem.invalid("游记状态不正确");
        String where=" WHERE n.user_id=? AND n.status<>'DELETED'"+(status.isBlank()?"":" AND n.status=?");
        var countArgs=new ArrayList<Object>();countArgs.add(user);if(!status.isBlank())countArgs.add(status);
        long total=db.queryForObject("SELECT COUNT(*) FROM travel_note n"+where,Long.class,countArgs.toArray());
        var args=new ArrayList<Object>();args.add(user);args.addAll(countArgs);args.add(size);args.add((page-1)*size);
        var items=db.queryForList(CARD_SELECT+where+" ORDER BY n.updated_at DESC,n.id DESC LIMIT ? OFFSET ?",args.toArray()).stream().map(row->ownView(row,user,false)).toList();
        return Map.of("items",items,"total",total,"page",page,"size",size);
    }

    public Map<String,Object> mineDetail(String noteId,long user) {
        var row=row(CatalogService.id(noteId),false);
        if(!Objects.equals(((Number)row.get("user_id")).longValue(),user)||"DELETED".equals(row.get("status")))throw Problem.missing();
        return ownView(withCounts(row,user),user,true);
    }

    private Map<String,Object> row(long id,boolean lock) {
        var rows=db.queryForList("SELECT * FROM travel_note WHERE id=?"+(lock?" FOR UPDATE":""),id);
        if(rows.isEmpty())throw Problem.missing();return rows.get(0);
    }
    private Map<String,Object> withCounts(Map<String,Object> row,Long viewer) {
        var copy=new LinkedHashMap<>(row);
        long id=((Number)row.get("id")).longValue();
        copy.put("like_count",db.queryForObject("SELECT COUNT(*) FROM note_like WHERE note_id=?",Long.class,id));
        copy.put("comment_count",db.queryForObject("SELECT COUNT(*) FROM note_comment WHERE note_id=? AND status='PUBLISHED'",Long.class,id));
        Object cover=db.queryForList("SELECT asset_id FROM note_image WHERE note_id=? ORDER BY sort_order LIMIT 1",id).stream().findFirst().map(r->r.get("asset_id")).orElse(null);
        copy.put("cover_asset",cover);
        copy.put("liked",viewer==null?0L:db.queryForObject("SELECT COUNT(*) FROM note_like WHERE note_id=? AND user_id=?",Long.class,id,viewer));
        var author=db.queryForMap("SELECT nickname,avatar_asset_id FROM app_user WHERE id=?",row.get("user_id"));
        copy.put("nickname",author.get("nickname"));copy.put("avatar_asset_id",author.get("avatar_asset_id"));
        return copy;
    }
    private long authorAvatar(Map<String,Object> row){Object value=row.get("avatar_asset_id");return value==null?0:((Number)value).longValue();}
    private String avatar(Map<String,Object> row,String scope,long subject){
        long asset=authorAvatar(row);return asset==0?null:media.link(asset,scope,subject,0);
    }
    private String cover(Map<String,Object> row,long ref,boolean publicNote){
        Object value=row.get("cover_asset");if(value==null)return null;
        long asset=((Number)value).longValue();
        return media.link(asset,publicNote?"PUBLIC_NOTE":"PRIVATE_USER",publicNote?ref:((Number)row.get("user_id")).longValue(),ref);
    }
    private Map<String,Object> base(Map<String,Object> row,boolean detail,String avatarScope){
        var out=new LinkedHashMap<String,Object>();
        long id=((Number)row.get("id")).longValue();
        out.put("id",Long.toString(id));out.put("title",row.get("title"));out.put("excerpt",excerpt(row.get("content").toString()));
        out.put("authorId",row.get("user_id").toString());out.put("authorNickname",row.get("nickname"));out.put("authorAvatarUrl",avatar(row,avatarScope,((Number)row.get("user_id")).longValue()));
        out.put("publishedAt",Api.date(row.get("published_at")));out.put("likeCount",count(row,"like_count"));out.put("commentCount",count(row,"comment_count"));
        out.put("liked",count(row,"liked")>0);
        if(detail){
            out.put("content",row.get("content"));out.put("scenicId",row.get("scenic_id")==null?null:row.get("scenic_id").toString());
            out.put("imageUrls",imageUrls(id,"PUBLIC_NOTE",0));
        }
        return out;
    }
    /** 公开列表不返回封面时可空的封面链接。 */
    private Map<String,Object> view(Map<String,Object> row,Long viewer,boolean detail) {
        var out=base(row,detail,"PUBLIC_AVATAR");
        long id=((Number)row.get("id")).longValue();
        out.put("coverUrl",cover(row,id,true));
        return out;
    }
    private Map<String,Object> ownView(Map<String,Object> row,long user,boolean detail) {
        var out=base(row,false,"PRIVATE_USER");
        long id=((Number)row.get("id")).longValue();
        out.put("coverUrl",cover(row,id,false));
        out.put("status",row.get("status"));out.put("version",row.get("version"));
        out.put("reviewReason",row.get("review_reason"));out.put("updatedAt",Api.date(row.get("updated_at")));
        out.put("imageAssetIds",imageAssets(id));
        if(detail){out.put("content",row.get("content"));out.put("scenicId",row.get("scenic_id")==null?null:row.get("scenic_id").toString());out.put("imageUrls",imageUrls(id,"PRIVATE_USER",user));}
        return out;
    }
    private List<String> imageAssets(long note){
        return db.queryForList("SELECT asset_id FROM note_image WHERE note_id=? ORDER BY sort_order",note).stream().map(r->r.get("asset_id").toString()).toList();
    }
    private List<String> imageUrls(long note,String scope,long subject){
        String ref=scope.equals("PUBLIC_NOTE")?Long.toString(note):"0";
        return imageAssets(note).stream().map(a->media.link(Long.parseLong(a),scope,subject,Long.parseLong(ref))).toList();
    }

    private List<Long> images(List<String> values,long user) {
        if(values.size()>9)throw Problem.invalid("游记最多9张图片");
        var ids=values.stream().map(CatalogService::id).toList();
        if(new HashSet<>(ids).size()!=ids.size())throw Problem.invalid("游记图片不能重复");
        ids.stream().sorted().forEach(id->media.checkNoteImage(id,user));
        return ids;
    }
    private Long scenic(String value) {
        if(value==null||value.isBlank())return null;
        long id=CatalogService.id(value);
        if(db.queryForObject("SELECT COUNT(*) FROM scenic_spot WHERE id=?",Integer.class,id)==0)throw Problem.invalid("关联景点不存在");
        return id;
    }
    private void bindImages(long note,List<Long> images,long user) {
        var previous=db.queryForList("SELECT asset_id FROM note_image WHERE note_id=?",Long.class,note);
        db.update("DELETE FROM note_image WHERE note_id=?",note);
        for(int i=0;i<images.size();i++)db.update("INSERT INTO note_image(note_id,asset_id,sort_order,created_at,updated_at) VALUES (?,?,?,?,?)",note,images.get(i),i,Api.now(),Api.now());
        for(Long asset:images)db.update("UPDATE file_asset SET status='ACTIVE',updated_at=?,version=version+1 WHERE id=? AND status='TEMP'",Api.now(),asset);
        for(Long asset:previous)if(!images.contains(asset))releaseAsset(asset,user);
    }
    /** 解除引用后，仅当没有其他游记或头像引用时标记为待清理，避免误删共用文件。 */
    private void releaseAsset(long asset,long user) {
        if(db.queryForObject("SELECT COUNT(*) FROM note_image WHERE asset_id=?",Integer.class,asset)>0)return;
        if(db.queryForObject("SELECT COUNT(*) FROM app_user WHERE avatar_asset_id=?",Integer.class,asset)>0)return;
        db.update("UPDATE file_asset SET status='DELETED',updated_at=?,version=version+1 WHERE id=? AND owner_user_id=? AND status='ACTIVE'",Api.now(),asset,user);
    }

    public Map<String,Object> draftReceipt(long user,String key) {
        return creationReceipt("travel_note",user,key);
    }
    public Map<String,Object> commentReceipt(long user,String key) {
        return creationReceipt("note_comment",user,key);
    }
    private Map<String,Object> creationReceipt(String table,long user,String key) {
        validateCreationKey(key);
        var rows=db.queryForList("SELECT id,status FROM "+table+" WHERE user_id=? AND creation_key=?",user,key);
        var response=new LinkedHashMap<String,Object>();
        response.put("creationKey",key);
        // Keep tombstones visible to the author so a deleted submission is never replayed.
        response.put("result",rows.isEmpty()?null:Map.of("id",rows.get(0).get("id").toString(),"status",rows.get(0).get("status")));
        return response;
    }
    private void validateCreationKey(String key) {
        if(!key.matches("[0-9a-fA-F]{8}(-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}"))throw Problem.invalid("请求编号格式不正确");
    }

    // Serialize retries of one author before reading the receipt. The business row and
    // its immutable creation signature commit together; old clients may omit the key.
    private Long replay(String table,long user,String key,String hash) {
        if(key==null)return null;
        validateCreationKey(key);
        db.queryForObject("SELECT id FROM app_user WHERE id=? FOR UPDATE",Long.class,user);
        var rows=db.queryForList("SELECT id,creation_hash FROM "+table+" WHERE user_id=? AND creation_key=? FOR UPDATE",user,key);
        if(rows.isEmpty())return null;
        if(!hash.equals(rows.get(0).get("creation_hash")))throw new Problem(409,"IDEMPOTENCY_CONFLICT","同一请求号的提交内容不一致");
        return ((Number)rows.get(0).get("id")).longValue();
    }
    private String creationHash(String key,String... fields) {
        if(key==null)return null;
        try {
            var digest=java.security.MessageDigest.getInstance("SHA-256");
            for(String field:fields){
                byte[] bytes=field.getBytes(java.nio.charset.StandardCharsets.UTF_8);
                digest.update(java.nio.ByteBuffer.allocate(4).putInt(bytes.length).array());
                digest.update(bytes);
            }
            return HexFormat.of().formatHex(digest.digest());
        } catch(java.security.NoSuchAlgorithmException impossible){throw new IllegalStateException(impossible);}
    }
    @Transactional public Map<String,Object> create(NoteWrite in,long user) { return create(in,user,null); }
    @Transactional public Map<String,Object> create(NoteWrite in,long user,String requestKey) {
        if(in.version()!=null)throw Problem.invalid("新建游记不接受version");
        String title=text(in.title()),content=text(in.content());
        if(title.length()>60||content.length()>10000)throw Problem.invalid("标题最多60个字符，正文最多10000个字符");
        var imageIds=in.imageAssetIds().stream().map(CatalogService::id).map(Object::toString).toList();
        String hash=creationHash(requestKey,title,content,text(in.scenicId()),String.join(",",imageIds));
        Long existing=replay("travel_note",user,requestKey,hash);
        if(existing!=null)return mineDetail(existing.toString(),user);
        Long spot=scenic(in.scenicId());var images=images(in.imageAssetIds(),user);
        var now=Api.now();
        org.springframework.jdbc.support.KeyHolder key=new org.springframework.jdbc.support.GeneratedKeyHolder();
        db.update(connection->{var ps=connection.prepareStatement("INSERT INTO travel_note(user_id,scenic_id,title,content,status,created_at,updated_at,creation_key,creation_hash) VALUES (?,?,?,?,'DRAFT',?,?,?,?)",new String[]{"id"});Object[] values={user,spot,title,content,now,now,requestKey,hash};for(int i=0;i<values.length;i++)ps.setObject(i+1,values[i]);return ps;},key);
        long id=Objects.requireNonNull(key.getKey()).longValue();
        bindImages(id,images,user);
        return mineDetail(Long.toString(id),user);
    }

    @Transactional public Map<String,Object> update(String noteId,NoteWrite in,long user) {
        long id=CatalogService.id(noteId);var current=row(id,true);owned(current,user);
        String status=current.get("status").toString();
        if("DELETED".equals(status))throw new Problem(409,"STATE_CONFLICT","已删除的游记不能修改");
        conflict(current,in.version());
        String title=text(in.title()),content=text(in.content());
        if(title.length()>60||content.length()>10000)throw Problem.invalid("标题最多60个字符，正文最多10000个字符");
        Long spot=scenic(in.scenicId());var images=images(in.imageAssetIds(),user);var now=Api.now();
        db.update("UPDATE travel_note SET scenic_id=?,title=?,content=?,status='DRAFT',updated_at=?,version=version+1 WHERE id=?",spot,title,content,now,id);
        bindImages(id,images,user);
        return mineDetail(noteId,user);
    }

    @Transactional public Map<String,Object> submit(String noteId,int version,long user) {
        long id=CatalogService.id(noteId);var current=row(id,true);owned(current,user);conflict(current,version);
        String status=current.get("status").toString();
        if(!Set.of("DRAFT","REJECTED").contains(status))throw new Problem(409,"STATE_CONFLICT","仅草稿或已驳回的游记可以提交审核");
        String title=current.get("title").toString(),content=current.get("content").toString();
        if(title.strip().length()<1||title.strip().length()>60)throw Problem.invalid("提交审核时标题需为1至60个字符");
        if(content.strip().length()<20||content.strip().length()>10000)throw Problem.invalid("提交审核时正文需为20至10000个字符");
        Object spot=current.get("scenic_id");
        if(spot!=null&&db.queryForObject("SELECT COUNT(*) FROM scenic_spot WHERE id=? AND status='PUBLISHED'",Integer.class,spot)==0)throw Problem.invalid("关联景点暂不可展示，请移除后再提交");
        for(String asset:imageAssets(id))media.checkNoteImage(Long.parseLong(asset),user);
        var now=Api.now();
        db.update("UPDATE travel_note SET status='PENDING',submitted_at=?,updated_at=?,version=version+1 WHERE id=?",now,now,id);
        return mineDetail(noteId,user);
    }

    @Transactional public Map<String,Object> delete(String noteId,int version,long user) {
        long id=CatalogService.id(noteId);var current=row(id,true);owned(current,user);conflict(current,version);
        if("DELETED".equals(current.get("status")))throw new Problem(409,"STATE_CONFLICT","游记已删除");
        var assets=db.queryForList("SELECT asset_id FROM note_image WHERE note_id=?",Long.class,id);
        var now=Api.now();
        db.update("UPDATE travel_note SET status='DELETED',updated_at=?,version=version+1 WHERE id=?",now,id);
        db.update("DELETE FROM note_image WHERE note_id=?",id);
        for(Long asset:assets)releaseAsset(asset,user);
        return Map.of("acknowledged",true,"id",Long.toString(id),"deleted",true);
    }
    private void owned(Map<String,Object> row,long user) {
        if(!Objects.equals(((Number)row.get("user_id")).longValue(),user))throw Problem.missing();
    }
    private void conflict(Map<String,Object> row,Integer version) {
        int current=((Number)row.get("version")).intValue();
        if(version==null||version!=current)throw new Problem(409,"VERSION_CONFLICT","内容已更新，请刷新后重试",Map.of("currentVersion",current));
    }

    @Transactional public Map<String,Object> like(String noteId,boolean liked,long user) {
        long id=CatalogService.id(noteId);
        if(liked&&db.queryForObject("SELECT COUNT(*) FROM travel_note WHERE id=? AND status='PUBLISHED'",Integer.class,id)==0)throw Problem.missing();
        if(liked)db.update("INSERT INTO note_like(user_id,note_id,created_at,updated_at) VALUES (?,?,?,?) ON DUPLICATE KEY UPDATE updated_at=VALUES(updated_at)",user,id,Api.now(),Api.now());
        else db.update("DELETE FROM note_like WHERE user_id=? AND note_id=?",user,id);
        long total=db.queryForObject("SELECT COUNT(*) FROM note_like WHERE note_id=?",Long.class,id);
        return Map.of("noteId",Long.toString(id),"liked",liked,"likeCount",total);
    }

    public Map<String,Object> comments(String noteId,int page,int size) {
        page(page,size);long id=CatalogService.id(noteId);
        if(db.queryForObject("SELECT COUNT(*) FROM travel_note WHERE id=? AND status='PUBLISHED'",Integer.class,id)==0)throw Problem.missing();
        long total=db.queryForObject("SELECT COUNT(*) FROM note_comment WHERE note_id=? AND status='PUBLISHED'",Long.class,id);
        var items=db.queryForList("SELECT c.*,u.nickname,u.avatar_asset_id FROM note_comment c JOIN app_user u ON u.id=c.user_id WHERE c.note_id=? AND c.status='PUBLISHED' ORDER BY c.created_at ASC,c.id ASC LIMIT ? OFFSET ?",id,size,(page-1)*size).stream().map(row->commentView(row,"PUBLIC_AVATAR",null)).toList();
        return Map.of("items",items,"total",total,"page",page,"size",size);
    }
    @Transactional public Map<String,Object> comment(String noteId,String content,long user) { return comment(noteId,content,user,null); }
    @Transactional public Map<String,Object> comment(String noteId,String content,long user,String requestKey) {
        long id=CatalogService.id(noteId);
        String value=text(content);
        String hash=creationHash(requestKey,Long.toString(id),value);
        Long existing=replay("note_comment",user,requestKey,hash);
        if(db.queryForObject("SELECT COUNT(*) FROM travel_note WHERE id=? AND status='PUBLISHED'",Integer.class,id)==0)throw Problem.missing();
        if(existing!=null)return ownComment(existing);
        if(value.isEmpty()||value.length()>500)throw Problem.invalid("评论需为1至500个字符");
        if(value.chars().anyMatch(Character::isISOControl))throw Problem.invalid("评论不能含控制字符");
        var now=Api.now();
        org.springframework.jdbc.support.KeyHolder key=new org.springframework.jdbc.support.GeneratedKeyHolder();
        db.update(connection->{var ps=connection.prepareStatement("INSERT INTO note_comment(note_id,user_id,content,status,created_at,updated_at,creation_key,creation_hash) VALUES (?,?,?,'PENDING',?,?,?,?)",new String[]{"id"});Object[] values={id,user,value,now,now,requestKey,hash};for(int i=0;i<values.length;i++)ps.setObject(i+1,values[i]);return ps;},key);
        long commentId=Objects.requireNonNull(key.getKey()).longValue();
        return ownComment(commentId);
    }
    public Map<String,Object> myComments(long user,int page,int size,String status) {
        page(page,size);
        if(!status.isBlank()&&!COMMENT_STATUS.contains(status))throw Problem.invalid("评论状态不正确");
        String where=" WHERE c.user_id=? AND c.status<>'DELETED'"+(status.isBlank()?"":" AND c.status=?");
        var args=new ArrayList<Object>();args.add(user);if(!status.isBlank())args.add(status);
        long total=db.queryForObject("SELECT COUNT(*) FROM note_comment c"+where,Long.class,args.toArray());
        var pageArgs=new ArrayList<>(args);pageArgs.add(size);pageArgs.add((page-1)*size);
        var items=db.queryForList("SELECT c.*,u.nickname,u.avatar_asset_id,n.title AS note_title,n.status AS note_status FROM note_comment c JOIN app_user u ON u.id=c.user_id JOIN travel_note n ON n.id=c.note_id"+where+" ORDER BY c.created_at DESC,c.id DESC LIMIT ? OFFSET ?",pageArgs.toArray()).stream().map(row->ownCommentView(row,null)).toList();
        return Map.of("items",items,"total",total,"page",page,"size",size);
    }
    @Transactional public Map<String,Object> deleteComment(String commentId,int version,long user) {
        long id=CatalogService.id(commentId);
        var rows=db.queryForList("SELECT * FROM note_comment WHERE id=? FOR UPDATE",id);
        if(rows.isEmpty())throw Problem.missing();var row=rows.get(0);
        if(!Objects.equals(((Number)row.get("user_id")).longValue(),user))throw Problem.missing();
        conflict(row,version);
        if("DELETED".equals(row.get("status")))throw new Problem(409,"STATE_CONFLICT","评论已删除");
        db.update("UPDATE note_comment SET status='DELETED',updated_at=?,version=version+1 WHERE id=?",Api.now(),id);
        return Map.of("acknowledged",true,"id",Long.toString(id),"deleted",true);
    }
    private Map<String,Object> commentView(Map<String,Object> row,String avatarScope,Long admin) {
        var out=new LinkedHashMap<String,Object>();
        out.put("id",row.get("id").toString());out.put("noteId",row.get("note_id").toString());out.put("userId",row.get("user_id").toString());
        out.put("nickname",row.get("nickname"));
        out.put("avatarUrl",avatar(row,avatarScope,admin==null?((Number)row.get("user_id")).longValue():admin));
        out.put("content",row.get("content"));out.put("createdAt",Api.date(row.get("created_at")));return out;
    }
    private Map<String,Object> ownCommentView(Map<String,Object> row,Long admin) {
        var out=commentView(row,admin==null?"PRIVATE_USER":"PRIVATE",admin);
        out.put("status",row.get("status"));out.put("version",row.get("version"));out.put("reviewReason",row.get("review_reason"));
        out.put("updatedAt",Api.date(row.get("updated_at")));out.put("noteTitle",row.get("note_title"));out.put("noteStatus",row.get("note_status"));
        return out;
    }
    private Map<String,Object> ownComment(long id) {
        return ownComment(id,null);
    }
    private Map<String,Object> ownComment(long id,Long admin) {
        var row=db.queryForMap("SELECT c.*,u.nickname,u.avatar_asset_id,n.title AS note_title,n.status AS note_status FROM note_comment c JOIN app_user u ON u.id=c.user_id JOIN travel_note n ON n.id=c.note_id WHERE c.id=?",id);
        return ownCommentView(row,admin);
    }

    @Transactional public Map<String,Object> favorite(String spotId,boolean favorite,long user) {
        long id=CatalogService.id(spotId);
        if(favorite&&db.queryForObject("SELECT COUNT(*) FROM scenic_spot WHERE id=? AND status='PUBLISHED'",Integer.class,id)==0)throw Problem.missing();
        if(favorite)db.update("INSERT INTO scenic_favorite(user_id,scenic_id,created_at,updated_at) VALUES (?,?,?,?) ON DUPLICATE KEY UPDATE updated_at=VALUES(updated_at)",user,id,Api.now(),Api.now());
        else db.update("DELETE FROM scenic_favorite WHERE user_id=? AND scenic_id=?",user,id);
        return Map.of("spotId",Long.toString(id),"favorite",favorite);
    }
    public boolean favoriteState(long user,String spotId) {
        return db.queryForObject("SELECT COUNT(*) FROM scenic_favorite WHERE user_id=? AND scenic_id=?",Integer.class,user,CatalogService.id(spotId))>0;
    }
    public Map<String,Object> favorites(long user,int page,int size) {
        page(page,size);
        long total=db.queryForObject("SELECT COUNT(*) FROM scenic_favorite WHERE user_id=?",Long.class,user);
        var items=db.queryForList("SELECT f.scenic_id,f.created_at,s.name,s.city,s.cover_asset_id,s.status FROM scenic_favorite f JOIN scenic_spot s ON s.id=f.scenic_id WHERE f.user_id=? ORDER BY f.created_at DESC,f.id DESC LIMIT ? OFFSET ?",user,size,(page-1)*size).stream().map(row->{
            boolean available="PUBLISHED".equals(row.get("status"));
            var out=new LinkedHashMap<String,Object>();
            out.put("spotId",row.get("scenic_id").toString());out.put("name",row.get("name"));out.put("city",row.get("city"));
            out.put("coverUrl",available?media.link(((Number)row.get("cover_asset_id")).longValue(),"PUBLIC",0,((Number)row.get("scenic_id")).longValue()):null);
            out.put("available",available);out.put("favoritedAt",Api.date(row.get("created_at")));return out;
        }).toList();
        return Map.of("items",items,"total",total,"page",page,"size",size);
    }

    // ---- 管理端 ----
    public Map<String,Object> adminList(int page,int size,String status,String userId,String keyword,long admin) {
        page(page,size);
        if(!status.isBlank()&&!NOTE_STATUS.contains(status))throw Problem.invalid("游记状态不正确");
        if(keyword.length()>50)throw Problem.invalid("关键词最多50个字符");
        var where=new StringBuilder(" WHERE n.status<>'DELETED'");var args=new ArrayList<Object>();
        if(!status.isBlank()){where.append(" AND n.status=?");args.add(status);}
        if(userId!=null&&!userId.isBlank()){where.append(" AND n.user_id=?");args.add(CatalogService.id(userId));}
        if(!keyword.isBlank()){where.append(" AND n.title LIKE ? ESCAPE '!'");args.add("%"+keyword.trim().replace("!","!!").replace("%","!%").replace("_","!_")+"%");}
        long total=db.queryForObject("SELECT COUNT(*) FROM travel_note n"+where,Long.class,args.toArray());
        var pageArgs=new ArrayList<>(args);pageArgs.add(size);pageArgs.add((page-1)*size);
        var items=db.queryForList(CARD_SELECT+where+" ORDER BY n.updated_at DESC,n.id DESC LIMIT ? OFFSET ?",prepend(0L,pageArgs)).stream().map(row->adminView(row,admin,null)).toList();
        return Map.of("items",items,"total",total,"page",page,"size",size);
    }
    private static Object[] prepend(Object first,List<Object> rest){var all=new ArrayList<Object>();all.add(first);all.addAll(rest);return all.toArray();}

    public Map<String,Object> adminDetail(String noteId,long admin) {
        long id=CatalogService.id(noteId);var row=row(id,false);
        return adminView(withCounts(row,null),admin,id);
    }
    private Map<String,Object> adminView(Map<String,Object> row,long admin,Long known) {
        var out=new LinkedHashMap<>(row);
        long id=known==null?((Number)row.get("id")).longValue():known;
        var baseOut=new LinkedHashMap<String,Object>();
        baseOut.put("id",Long.toString(id));baseOut.put("title",row.get("title"));baseOut.put("excerpt",excerpt(row.get("content").toString()));
        baseOut.put("authorId",row.get("user_id").toString());baseOut.put("authorNickname",row.get("nickname"));
        long avatar=row.get("avatar_asset_id")==null?0:((Number)row.get("avatar_asset_id")).longValue();
        baseOut.put("authorAvatarUrl",avatar==0?null:media.link(avatar,"PRIVATE",admin,0));
        baseOut.put("publishedAt",Api.date(row.get("published_at")));baseOut.put("likeCount",count(row,"like_count"));baseOut.put("commentCount",count(row,"comment_count"));
        baseOut.put("liked",false);baseOut.put("coverUrl",row.get("cover_asset")==null?null:media.link(((Number)row.get("cover_asset")).longValue(),"PRIVATE",admin,0));
        baseOut.put("content",row.get("content"));baseOut.put("scenicId",row.get("scenic_id")==null?null:row.get("scenic_id").toString());
        baseOut.put("imageUrls",imageAssets(id).stream().map(a->media.link(Long.parseLong(a),"PRIVATE",admin,0)).toList());
        baseOut.put("imageAssetIds",imageAssets(id));
        baseOut.put("status",row.get("status"));baseOut.put("version",row.get("version"));baseOut.put("reviewReason",row.get("review_reason"));
        baseOut.put("updatedAt",Api.date(row.get("updated_at")));baseOut.put("submittedAt",Api.date(row.get("submitted_at")));baseOut.put("reviewedAt",Api.date(row.get("reviewed_at")));
        baseOut.put("reviewAdminId",row.get("review_admin_id")==null?null:row.get("review_admin_id").toString());
        return baseOut;
    }

    @Transactional public Map<String,Object> review(String noteId,ReviewWrite in,long admin) {
        long id=CatalogService.id(noteId);var current=row(id,true);conflict(current,in.version());
        if(!"PENDING".equals(current.get("status")))throw new Problem(409,"STATE_CONFLICT","仅待审核游记可以审核");
        boolean approve="APPROVE".equals(in.decision());String reason=approve?null:reason(in.reason());
        var now=Api.now();
        db.update("UPDATE travel_note SET status=?,published_at=?,review_admin_id=?,review_reason=?,reviewed_at=?,updated_at=?,version=version+1 WHERE id=?",approve?"PUBLISHED":"REJECTED",approve?now:current.get("published_at"),admin,reason,now,now,id);
        audit.write(admin,"NOTE_REVIEW","TRAVEL_NOTE",Long.toString(id),Map.of("status",current.get("status"),"version",current.get("version")),Map.of("status",approve?"PUBLISHED":"REJECTED","version",((Number)current.get("version")).intValue()+1),reason);
        return adminDetail(noteId,admin);
    }
    @Transactional public Map<String,Object> hide(String noteId,HideWrite in,long admin) {
        long id=CatalogService.id(noteId);var current=row(id,true);conflict(current,in.version());
        if(!"PUBLISHED".equals(current.get("status")))throw new Problem(409,"STATE_CONFLICT","仅已发布游记可以下架");
        String reason=reason(in.reason());var now=Api.now();
        db.update("UPDATE travel_note SET status='HIDDEN',review_admin_id=?,review_reason=?,reviewed_at=?,updated_at=?,version=version+1 WHERE id=?",admin,reason,now,now,id);
        audit.write(admin,"NOTE_HIDE","TRAVEL_NOTE",Long.toString(id),Map.of("status",current.get("status"),"version",current.get("version")),Map.of("status","HIDDEN","version",((Number)current.get("version")).intValue()+1),reason);
        return adminDetail(noteId,admin);
    }

    public Map<String,Object> adminComments(int page,int size,String status,String noteId,String userId,long admin) {
        page(page,size);
        if(!status.isBlank()&&!COMMENT_STATUS.contains(status))throw Problem.invalid("评论状态不正确");
        var where=new StringBuilder(" WHERE 1=1");var args=new ArrayList<Object>();
        if(!status.isBlank()){where.append(" AND c.status=?");args.add(status);}
        if(noteId!=null&&!noteId.isBlank()){where.append(" AND c.note_id=?");args.add(CatalogService.id(noteId));}
        if(userId!=null&&!userId.isBlank()){where.append(" AND c.user_id=?");args.add(CatalogService.id(userId));}
        long total=db.queryForObject("SELECT COUNT(*) FROM note_comment c"+where,Long.class,args.toArray());
        var pageArgs=new ArrayList<>(args);pageArgs.add(size);pageArgs.add((page-1)*size);
        var items=db.queryForList("SELECT c.*,u.nickname,u.avatar_asset_id,n.title AS note_title,n.status AS note_status FROM note_comment c JOIN app_user u ON u.id=c.user_id JOIN travel_note n ON n.id=c.note_id"+where+" ORDER BY c.created_at DESC,c.id DESC LIMIT ? OFFSET ?",pageArgs.toArray()).stream().map(row->{
            return ownCommentView(row,admin);
        }).toList();
        return Map.of("items",items,"total",total,"page",page,"size",size);
    }
    @Transactional public Map<String,Object> reviewComment(String commentId,ReviewWrite in,long admin) {
        long id=CatalogService.id(commentId);
        var rows=db.queryForList("SELECT * FROM note_comment WHERE id=? FOR UPDATE",id);
        if(rows.isEmpty())throw Problem.missing();var current=rows.get(0);conflict(current,in.version());
        if(!"PENDING".equals(current.get("status")))throw new Problem(409,"STATE_CONFLICT","仅待审核评论可以审核");
        long note=((Number)current.get("note_id")).longValue();
        if(db.queryForObject("SELECT COUNT(*) FROM travel_note WHERE id=? AND status='PUBLISHED'",Integer.class,note)==0)throw new Problem(409,"STATE_CONFLICT","所属游记已不可公开，不能审核其评论");
        boolean approve="APPROVE".equals(in.decision());String reason=approve?null:reason(in.reason());var now=Api.now();
        db.update("UPDATE note_comment SET status=?,review_admin_id=?,review_reason=?,reviewed_at=?,updated_at=?,version=version+1 WHERE id=?",approve?"PUBLISHED":"REJECTED",admin,reason,now,now,id);
        audit.write(admin,"COMMENT_REVIEW","NOTE_COMMENT",Long.toString(id),Map.of("status","PENDING","version",current.get("version")),Map.of("status",approve?"PUBLISHED":"REJECTED","version",((Number)current.get("version")).intValue()+1),reason);
        return ownComment(id,admin);
    }
    @Transactional public Map<String,Object> hideComment(String commentId,HideWrite in,long admin) {
        long id=CatalogService.id(commentId);
        var rows=db.queryForList("SELECT * FROM note_comment WHERE id=? FOR UPDATE",id);
        if(rows.isEmpty())throw Problem.missing();var current=rows.get(0);conflict(current,in.version());
        if(!"PUBLISHED".equals(current.get("status")))throw new Problem(409,"STATE_CONFLICT","仅已发布评论可以下架");
        String reason=reason(in.reason());var now=Api.now();
        db.update("UPDATE note_comment SET status='HIDDEN',review_admin_id=?,review_reason=?,reviewed_at=?,updated_at=?,version=version+1 WHERE id=?",admin,reason,now,now,id);
        audit.write(admin,"COMMENT_HIDE","NOTE_COMMENT",Long.toString(id),Map.of("status","PUBLISHED","version",current.get("version")),Map.of("status","HIDDEN","version",((Number)current.get("version")).intValue()+1),reason);
        return ownComment(id,admin);
    }

    /** 供推荐与统计复用的近30天热度口径。 */
    public static LocalDateTime windowStart(LocalDateTime now){return now.minusDays(30);}
}
