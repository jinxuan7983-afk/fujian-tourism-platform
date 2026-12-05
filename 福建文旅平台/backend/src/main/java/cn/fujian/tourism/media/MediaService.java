package cn.fujian.tourism.media;

import cn.fujian.tourism.auth.AuthService;
import cn.fujian.tourism.common.*;
import java.util.*;
import java.io.*;
import java.nio.charset.StandardCharsets;
import java.nio.file.*;
import java.security.*;
import java.time.Instant;
import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;
import javax.imageio.ImageIO;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.core.io.*;
import org.springframework.http.*;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.support.*;
import org.springframework.stereotype.Service;
import org.springframework.transaction.support.TransactionTemplate;
import org.springframework.web.multipart.MultipartFile;

@Service
public class MediaService {
    private final JdbcTemplate db;private final TransactionTemplate tx;private final Path root;private final byte[] secret;
    public MediaService(JdbcTemplate db,TransactionTemplate tx,@Value("${app.media-dir}") String dir,@Value("${app.media-secret}") String secret) throws IOException {
        this.db=db;this.tx=tx;this.root=Path.of(dir).toAbsolutePath().normalize();Files.createDirectories(root);
        if(secret.length()<32)throw new IllegalStateException("媒体签名密钥至少32字符");this.secret=secret.getBytes(StandardCharsets.UTF_8);
    }
    public String link(long id,String scope,long subject,long ref) {
        long expiry=Instant.now().plusSeconds(600).getEpochSecond();String data=id+":"+scope+":"+subject+":"+ref+":"+expiry;
        return "/api/v1/media/"+id+"?scope="+scope+"&subject="+subject+"&ref="+ref+"&exp="+expiry+"&signature="+sign(data);
    }
    private String sign(String data) {
        try{Mac m=Mac.getInstance("HmacSHA256");m.init(new SecretKeySpec(secret,"HmacSHA256"));return HexFormat.of().formatHex(m.doFinal(data.getBytes(StandardCharsets.UTF_8)));}
        catch(Exception e){throw new IllegalStateException(e);}
    }
    public Map<String,Object> access(long id,Long admin) {
        return access(id,admin==null?null:"ADMIN",admin);
    }
    public Map<String,Object> access(long id,String type,Long subject) {
        var file=asset(id);
        var reference=switch(Objects.toString(file.get("purpose"),"")) {
            case "RESOURCE_IMAGE" -> publicReference(id);
            case "AUDIO" -> publicAudioReference(id);
            case "NOTE_IMAGE", "AVATAR" -> publicCommunityReference(id,file);
            default -> null;
        };
        String url;
        if(reference!=null)url=link(id,reference.scope(),reference.subject(),reference.ref());
        else {
            if(subject==null)throw Problem.missing();
            if("ADMIN".equals(type))url=link(id,"PRIVATE",subject,0);
            else if("USER".equals(type) && "USER".equals(file.get("owner_type")) && Objects.equals(((Number)file.get("owner_user_id")).longValue(),subject))url=link(id,"PRIVATE_USER",subject,0);
            else throw Problem.missing();
        }
        return Map.of("assetId",Long.toString(id),"url",url,"expiresAt",Instant.now().plusSeconds(600).atZone(Api.ZONE).toOffsetDateTime().toString());
    }
    private record PublicReference(String scope,long subject,long ref) {}
    private PublicReference publicReference(long id) {
        for(String scope:List.of("PUBLIC","PUBLIC_ARTICLE","PUBLIC_ACTIVITY","PUBLIC_HOTEL")) {
            String table=scope.equals("PUBLIC")?"scenic_spot":scope.equals("PUBLIC_ARTICLE")?"article":scope.equals("PUBLIC_HOTEL")?"hotel":"activity";
            String ids=Set.of("PUBLIC","PUBLIC_HOTEL").contains(scope)?"gallery_asset_ids":"body_asset_ids";
            var refs=db.queryForList("SELECT id FROM "+table+" WHERE status='PUBLISHED' AND (cover_asset_id=? OR JSON_CONTAINS("+ids+",JSON_QUOTE(?))) ORDER BY id LIMIT 1",id,Long.toString(id));
            if(!refs.isEmpty())return new PublicReference(scope,0,((Number)refs.get(0).get("id")).longValue());
        }
        var rooms=db.queryForList("SELECT r.id FROM room_type r JOIN hotel h ON h.id=r.hotel_id WHERE r.cover_asset_id=? AND r.status='ENABLED' AND h.status='PUBLISHED' ORDER BY r.id LIMIT 1",id);
        return rooms.isEmpty()?null:new PublicReference("PUBLIC_ROOM",0,((Number)rooms.get(0).get("id")).longValue());
    }
    /** 音频仅在其所属景点已发布且本条讲解启用时公开；下架或停用后旧签名立即失效。 */
    private PublicReference publicAudioReference(long id) {
        var rows=db.queryForList("SELECT a.id FROM scenic_audio a JOIN scenic_spot s ON s.id=a.scenic_id WHERE a.asset_id=? AND a.status='ENABLED' AND s.status='PUBLISHED' ORDER BY a.id LIMIT 1",id);
        return rows.isEmpty()?null:new PublicReference("PUBLIC_AUDIO",0,((Number)rows.get(0).get("id")).longValue());
    }
    private Long activeUserImageOwner(Map<String,Object> file) {
        if(!"USER".equals(file.get("owner_type")) || !"ACTIVE".equals(file.get("status"))
            || !(file.get("owner_user_id") instanceof Number owner))return null;
        return owner.longValue();
    }
    private PublicReference publicCommunityReference(long id,Map<String,Object> file) {
        Long owner=activeUserImageOwner(file);
        if(owner==null)return null;
        if("AVATAR".equals(file.get("purpose"))) {
            return publicAvatarVisible(id,owner)?new PublicReference("PUBLIC_AVATAR",owner,0):null;
        }
        Long note=publicNoteReference(id,owner,null);
        return note==null?null:new PublicReference("PUBLIC_NOTE",0,note);
    }
    private Long publicNoteReference(long id,long owner,Long ref) {
        String query="""
            SELECT n.id FROM note_image ni JOIN travel_note n ON n.id=ni.note_id
            WHERE ni.asset_id=? AND n.user_id=? AND n.status='PUBLISHED'
            """;
        var notes=ref==null?db.queryForList(query+" ORDER BY n.id LIMIT 1",Long.class,id,owner)
            :db.queryForList(query+" AND n.id=?",Long.class,id,owner,ref);
        return notes.isEmpty()?null:notes.get(0);
    }
    private boolean publicAvatarVisible(long id,long owner) {
        return db.queryForObject("""
            SELECT COUNT(*) FROM app_user u
            WHERE u.id=? AND u.avatar_asset_id=? AND u.status='ENABLED'
              AND (EXISTS (SELECT 1 FROM travel_note n WHERE n.user_id=u.id AND n.status='PUBLISHED')
                OR EXISTS (SELECT 1 FROM note_comment c JOIN travel_note n ON n.id=c.note_id
                    WHERE c.user_id=u.id AND c.status='PUBLISHED' AND n.status='PUBLISHED'))
            """,Integer.class,owner,id)>0;
    }
    public void checkOwned(long id,long admin) {
        // 调用方须在绑定事务内按id升序取得图片行锁，与临时清理互斥。
        var rows=db.queryForList("SELECT * FROM file_asset WHERE id=? AND status<>'DELETED' FOR UPDATE",id);
        if(rows.isEmpty())throw Problem.missing();var a=rows.get(0);
        if(!"ADMIN".equals(a.get("owner_type")) || !Objects.equals(((Number)a.get("owner_admin_id")).longValue(),admin) || !"RESOURCE_IMAGE".equals(a.get("purpose")) || !Set.of("image/png","image/jpeg","image/webp").contains(a.get("mime_type")) || !Set.of("TEMP","ACTIVE").contains(a.get("status")))throw Problem.invalid("图片归属、用途或类型不正确");
    }
    private Map<String,Object> asset(long id){var rows=db.queryForList("SELECT * FROM file_asset WHERE id=? AND status<>'DELETED'",id);if(rows.isEmpty())throw Problem.missing();return rows.get(0);}
    public void checkOwnedAudio(long id,long admin) {
        var rows=db.queryForList("SELECT * FROM file_asset WHERE id=? AND status<>'DELETED' FOR UPDATE",id);
        if(rows.isEmpty())throw Problem.missing();var a=rows.get(0);
        if(!"ADMIN".equals(a.get("owner_type")) || !Objects.equals(((Number)a.get("owner_admin_id")).longValue(),admin) || !"AUDIO".equals(a.get("purpose")) || !Set.of("audio/mpeg","audio/mp4").contains(a.get("mime_type")) || !Set.of("TEMP","ACTIVE").contains(a.get("status")))throw Problem.invalid("音频归属、用途或类型不正确");
    }
    public void checkUserAvatar(long id,long user) {
        var rows=db.queryForList("SELECT * FROM file_asset WHERE id=? AND status<>'DELETED' FOR UPDATE",id);
        if(rows.isEmpty())throw Problem.missing();var file=rows.get(0);
        if(!"USER".equals(file.get("owner_type")) || !Objects.equals(((Number)file.get("owner_user_id")).longValue(),user) || !"AVATAR".equals(file.get("purpose")) || !Set.of("image/png","image/jpeg","image/webp").contains(file.get("mime_type")) || !Set.of("TEMP","ACTIVE").contains(file.get("status")))throw Problem.invalid("头像须为本人上传且用途为头像的图片");
    }
    public void checkNoteImage(long id,long user) {
        var rows=db.queryForList("SELECT * FROM file_asset WHERE id=? AND status<>'DELETED' FOR UPDATE",id);
        if(rows.isEmpty())throw Problem.missing();var file=rows.get(0);
        if(!"USER".equals(file.get("owner_type")) || !Objects.equals(((Number)file.get("owner_user_id")).longValue(),user) || !"NOTE_IMAGE".equals(file.get("purpose")) || !Set.of("image/png","image/jpeg","image/webp").contains(file.get("mime_type")) || !Set.of("TEMP","ACTIVE").contains(file.get("status")))throw Problem.invalid("游记图片须为本人上传且用途为游记图片");
    }
    public Map<String,Object> upload(MultipartFile upload,String purpose,long admin) throws IOException {
        return upload(upload,purpose,"ADMIN",admin);
    }
    public Map<String,Object> upload(MultipartFile upload,String purpose,String type,long subject) throws IOException {
        if("ADMIN".equals(type) && !Set.of("RESOURCE_IMAGE","AUDIO").contains(purpose))throw Problem.invalid("当前管理员仅支持资源图片或讲解音频上传");
        if("USER".equals(type) && !Set.of("AVATAR","NOTE_IMAGE").contains(purpose))throw new Problem(403,"FORBIDDEN","当前身份仅可上传头像或游记图片");
        if("AUDIO".equals(purpose))return uploadAudio(upload,type,subject);
        if(upload.isEmpty())throw Problem.invalid("请选择图片文件");
        if(upload.getSize()>5*1024*1024)throw new Problem(413,"FILE_TOO_LARGE","请选择不超过5MB的图片");
        byte[] data=upload.getBytes();String mime;
        if(data.length>=8 && data[0]==(byte)0x89 && data[1]==0x50 && data[2]==0x4e && data[3]==0x47)mime="image/png";
        else if(data.length>=3 && data[0]==(byte)0xff && data[1]==(byte)0xd8 && data[2]==(byte)0xff)mime="image/jpeg";
        else if(data.length>=12 && new String(data,0,4,StandardCharsets.US_ASCII).equals("RIFF") && new String(data,8,4,StandardCharsets.US_ASCII).equals("WEBP"))mime="image/webp";
        else throw new Problem(415,"UNSUPPORTED_MEDIA_TYPE","支持真实JPEG、PNG或静态WebP图片");
        if(mime.equals("image/webp") && data.length>20 && new String(data,12,4,StandardCharsets.US_ASCII).equals("VP8X") && (data[20]&2)!=0)throw new Problem(415,"UNSUPPORTED_MEDIA_TYPE","请将动画WebP转换为静态图片后上传");
        int width,height;
        try(var stream=ImageIO.createImageInputStream(new ByteArrayInputStream(data))){
            var readers=ImageIO.getImageReaders(stream);if(!readers.hasNext())throw new IOException("invalid image");var reader=readers.next();
            try{
                reader.setInput(stream);width=reader.getWidth(0);height=reader.getHeight(0);
                if(width<=0 || height<=0 || width>8000 || height>8000)throw Problem.invalid("图片边长不能超过8000像素");
                var decoded=reader.read(0);if(decoded==null || decoded.getWidth()!=width || decoded.getHeight()!=height)throw new IOException("invalid image");decoded.flush();
            }finally{reader.dispose();}
        }catch(IOException | IllegalArgumentException | IndexOutOfBoundsException e){throw new Problem(415,"UNSUPPORTED_MEDIA_TYPE","图片内容无法完整解析");}
        String storage=UUID.randomUUID()+(mime.equals("image/png")?".png":mime.equals("image/webp")?".webp":".jpg");Path target=storagePath(storage);Files.write(target,data,StandardOpenOption.CREATE_NEW);
        String original=Objects.toString(upload.getOriginalFilename(),"image").replace('\\','/');original=original.substring(original.lastIndexOf('/')+1);if(original.length()>255)original=original.substring(0,255);
        final String originalName=original.isBlank()?"image":original;final int w=width,h=height;
        try{
            Long id=insertAsset(type,subject,purpose,storage,originalName,mime,data,w,h,null);
            return Map.of("id",id.toString(),"purpose",purpose,"mimeType",mime,"sizeBytes",data.length,"width",width,"height",height,"previewUrl",link(id,"USER".equals(type)?"PRIVATE_USER":"PRIVATE",subject,0),"urlExpiresAt",Instant.now().plusSeconds(600).atZone(Api.ZONE).toOffsetDateTime().toString());
        }catch(RuntimeException e){Files.deleteIfExists(target);throw e;}
    }
    /** 讲解音频单独校验通道：仅管理员、20MB、真实MP3/M4A、时长不超过30分钟。 */
    private Map<String,Object> uploadAudio(MultipartFile upload,String type,long subject) throws IOException {
        if(!"ADMIN".equals(type))throw new Problem(403,"FORBIDDEN","仅管理员可上传讲解音频");
        if(upload.isEmpty())throw Problem.invalid("请选择音频文件");
        if(upload.getSize()>20*1024*1024)throw new Problem(413,"FILE_TOO_LARGE","音频文件不能超过20MB");
        byte[] data=upload.getBytes();
        var meta=AudioMeta.inspect(data);
        String storage=UUID.randomUUID()+(meta.mime().equals("audio/mpeg")?".mp3":".m4a");Path target=storagePath(storage);Files.write(target,data,StandardOpenOption.CREATE_NEW);
        String original=Objects.toString(upload.getOriginalFilename(),"audio").replace('\\','/');original=original.substring(original.lastIndexOf('/')+1);if(original.length()>255)original=original.substring(0,255);
        final String originalName=original.isBlank()?"audio":original;
        try{
            Long id=insertAsset(type,subject,"AUDIO",storage,originalName,meta.mime(),data,null,null,meta.durationSeconds());
            return Map.of("id",id.toString(),"purpose","AUDIO","mimeType",meta.mime(),"sizeBytes",data.length,"durationSeconds",meta.durationSeconds(),"previewUrl",link(id,"PRIVATE",subject,0),"urlExpiresAt",Instant.now().plusSeconds(600).atZone(Api.ZONE).toOffsetDateTime().toString());
        }catch(RuntimeException e){Files.deleteIfExists(target);throw e;}
    }
    private long insertAsset(String type,long subject,String purpose,String storage,String originalName,String mime,byte[] data,Integer width,Integer height,Integer duration) {
        Long id=tx.execute(status->{
            if("USER".equals(type)) {
                var owners=db.queryForList("SELECT status FROM app_user WHERE id=? FOR SHARE",subject);
                if(owners.isEmpty() || !"ENABLED".equals(owners.get(0).get("status")))throw new Problem(403,"ACCOUNT_DISABLED","账号已停用");
            }
            KeyHolder key=new GeneratedKeyHolder();
            db.update(connection->{var ps=connection.prepareStatement("INSERT INTO file_asset(owner_type,owner_admin_id,owner_user_id,purpose,storage_key,original_name,mime_type,size_bytes,sha256,width,height,duration_seconds,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)",new String[]{"id"});Object[] values={type,"ADMIN".equals(type)?subject:null,"USER".equals(type)?subject:null,purpose,storage,originalName,mime,data.length,AuthService.sha(data),width,height,duration,Api.now(),Api.now()};for(int i=0;i<values.length;i++)ps.setObject(i+1,values[i]);return ps;},key);
            return Objects.requireNonNull(key.getKey()).longValue();
        });
        return Objects.requireNonNull(id);
    }
    public ResponseEntity<Resource> read(long id,String scope,long subject,long ref,long expiry,String signature,String range) throws IOException {
        String wanted=sign(id+":"+scope+":"+subject+":"+ref+":"+expiry);
        if(!MessageDigest.isEqual(wanted.getBytes(StandardCharsets.UTF_8),signature.getBytes(StandardCharsets.UTF_8)))throw new Problem(403,"FORBIDDEN","媒体签名不正确");
        if(expiry<=Instant.now().getEpochSecond())throw new Problem(401,"MEDIA_LINK_EXPIRED","图片链接已过期，请刷新获取");
        var a=asset(id);
        if(Set.of("PUBLIC","PUBLIC_ARTICLE","PUBLIC_ACTIVITY","PUBLIC_HOTEL").contains(scope)){
            String table=scope.equals("PUBLIC")?"scenic_spot":scope.equals("PUBLIC_ARTICLE")?"article":scope.equals("PUBLIC_HOTEL")?"hotel":"activity";
            String ids=Set.of("PUBLIC","PUBLIC_HOTEL").contains(scope)?"gallery_asset_ids":"body_asset_ids";
            if(!"RESOURCE_IMAGE".equals(a.get("purpose")) || db.queryForObject("SELECT COUNT(*) FROM "+table+" WHERE id=? AND status='PUBLISHED' AND (cover_asset_id=? OR JSON_CONTAINS("+ids+",JSON_QUOTE(?)))",Integer.class,ref,id,Long.toString(id))==0)throw Problem.missing();
        }else if("PUBLIC_ROOM".equals(scope)){
            if(!"RESOURCE_IMAGE".equals(a.get("purpose"))||db.queryForObject("SELECT COUNT(*) FROM room_type r JOIN hotel h ON h.id=r.hotel_id WHERE r.id=? AND r.cover_asset_id=? AND r.status='ENABLED' AND h.status='PUBLISHED'",Integer.class,ref,id)==0)throw Problem.missing();
        }else if("PUBLIC_AUDIO".equals(scope)){
            if(!"AUDIO".equals(a.get("purpose"))||db.queryForObject("SELECT COUNT(*) FROM scenic_audio au JOIN scenic_spot s ON s.id=au.scenic_id WHERE au.id=? AND au.asset_id=? AND au.status='ENABLED' AND s.status='PUBLISHED'",Integer.class,ref,id)==0)throw Problem.missing();
        }else if("PUBLIC_NOTE".equals(scope)){
            // 游记图片只随已发布游记公开；草稿、待审、驳回、下架状态一律不可匿名读取。
            Long owner=activeUserImageOwner(a);
            if(!"NOTE_IMAGE".equals(a.get("purpose"))||owner==null||publicNoteReference(id,owner,ref)==null)throw Problem.missing();
        }else if("PUBLIC_AVATAR".equals(scope)){
            Long owner=activeUserImageOwner(a);
            if(!"AVATAR".equals(a.get("purpose"))||owner==null||owner!=subject||!publicAvatarVisible(id,owner))throw Problem.missing();
        }else if("PRIVATE".equals(scope)){
            if(db.queryForObject("SELECT COUNT(*) FROM admin_user WHERE id=? AND status='ENABLED'",Integer.class,subject)==0)throw Problem.missing();
        }else if("PRIVATE_USER".equals(scope)){
            if(!"USER".equals(a.get("owner_type")) || !Objects.equals(((Number)a.get("owner_user_id")).longValue(),subject) || !Set.of("AVATAR","NOTE_IMAGE").contains(a.get("purpose")) || db.queryForObject("SELECT COUNT(*) FROM app_user WHERE id=? AND status='ENABLED'",Integer.class,subject)==0)throw Problem.missing();
        }else throw new Problem(403,"FORBIDDEN","媒体访问范围不正确");
        Path file=storagePath(a.get("storage_key").toString());if(Files.isSymbolicLink(file) || !Files.isRegularFile(file))throw Problem.missing();
        MediaType type=MediaType.parseMediaType(a.get("mime_type").toString());
        if("PUBLIC_NOTE".equals(scope)||"PUBLIC_AVATAR".equals(scope)) {
            byte[] image=PublicNotePhoto.render(Files.readAllBytes(file),type.toString());
            return ResponseEntity.ok().contentType(type).cacheControl(CacheControl.noStore()).body(new ByteArrayResource(image));
        }
        if("AUDIO".equals(a.get("purpose")) && range!=null && !range.isBlank() && range.startsWith("bytes=") && !range.contains(","))return partial(file,type,range);
        return ResponseEntity.ok().contentType(type).header("Accept-Ranges","bytes").cacheControl(CacheControl.noStore()).body(new FileSystemResource(file));
    }
    /** 音频Range读取：客户端拖动进度或链接过期后重新取链，都只读取请求的字节区间。 */
    private ResponseEntity<Resource> partial(Path file,MediaType type,String header) throws IOException {
        long size=Files.size(file);String[] parts=header.substring(6).split("-",-1);long start,end;
        try{
            if(parts[0].isBlank()) {
                long suffix=Long.parseLong(parts[1].trim());if(suffix<=0)throw new NumberFormatException();
                start=Math.max(0,size-suffix);end=size-1;
            }else {
                start=Long.parseLong(parts[0].trim());end=parts.length>1 && !parts[1].isBlank()?Long.parseLong(parts[1].trim()):size-1;
            }
        }catch(NumberFormatException e){throw new Problem(416,"RANGE_NOT_SATISFIABLE","音频区间不正确");}
        if(start<0 || start>=size || end<start)throw new Problem(416,"RANGE_NOT_SATISFIABLE","音频区间不正确");
        end=Math.min(end,size-1);long length=end-start+1;
        InputStream in=Files.newInputStream(file);
        try{
            return ResponseEntity.status(206).contentType(type).header("Accept-Ranges","bytes")
                .header("Content-Range","bytes "+start+"-"+end+"/"+size).contentLength(length)
                .cacheControl(CacheControl.noStore()).body(new InputStreamResource(new BoundedInputStream(in,start,length)));
        }catch(RuntimeException e){in.close();throw e;}
    }
    private static final class BoundedInputStream extends InputStream {
        private final InputStream in;private long remaining;
        BoundedInputStream(InputStream in,long skip,long length) throws IOException {this.in=in;this.remaining=length;long left=skip;while(left>0){long moved=in.skip(left);if(moved<=0)break;left-=moved;}if(left>0){in.close();throw new IOException("音频区间超出文件范围");}}
        @Override public int read() throws IOException {if(remaining<=0)return -1;int value=in.read();if(value>=0)remaining--;return value;}
        @Override public int read(byte[] buffer,int offset,int length) throws IOException {if(remaining<=0)return -1;int count=in.read(buffer,offset,(int)Math.min(length,remaining));if(count>0)remaining-=count;return count;}
        @Override public void close() throws IOException {in.close();}
    }
    Path storagePath(String storage) {
        if(!storage.matches("[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\\.(png|jpg|webp|mp3|m4a)"))throw Problem.missing();
        Path file=root.resolve(storage).normalize();if(!file.startsWith(root))throw Problem.missing();return file;
    }
}
