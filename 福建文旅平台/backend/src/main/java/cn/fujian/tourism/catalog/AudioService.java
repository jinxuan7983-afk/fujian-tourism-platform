package cn.fujian.tourism.catalog;

import cn.fujian.tourism.common.*;
import cn.fujian.tourism.media.MediaService;
import jakarta.validation.constraints.*;
import java.util.*;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.support.GeneratedKeyHolder;
import org.springframework.jdbc.support.KeyHolder;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/** 景点讲解音频：管理员维护标题、文字稿、排序与启用状态，时长只取文件元数据。 */
@Service
public class AudioService {
    private final JdbcTemplate db;private final MediaService media;private final Audit audit;
    public AudioService(JdbcTemplate db,MediaService media,Audit audit){this.db=db;this.media=media;this.audit=audit;}

    public record AudioWrite(@NotBlank String assetId,@NotBlank @Size(max=100) String title,
        @NotBlank @Size(max=20000) String transcript,Integer sortOrder,
        @NotBlank @Pattern(regexp="ENABLED|DISABLED") String status,@Min(1) Integer version) {}

    public Map<String,Object> list(long spotId,int page,int size,String status) {
        if(page<1 || page>100000 || size<1 || size>50)throw Problem.invalid("分页范围不正确");
        if(!status.isBlank() && !Set.of("ENABLED","DISABLED").contains(status))throw Problem.invalid("状态不正确");
        if(db.queryForObject("SELECT COUNT(*) FROM scenic_spot WHERE id=?",Integer.class,spotId)==0)throw Problem.missing();
        String where=" WHERE scenic_id=?"+(status.isBlank()?"":" AND status=?");
        var args=new ArrayList<Object>();args.add(spotId);if(!status.isBlank())args.add(status);
        long total=db.queryForObject("SELECT COUNT(*) FROM scenic_audio"+where,Long.class,args.toArray());
        var queryArgs=new ArrayList<>(args);queryArgs.add(size);queryArgs.add((page-1)*size);
        var rows=db.queryForList("SELECT * FROM scenic_audio"+where+" ORDER BY sort_order,id LIMIT ? OFFSET ?",queryArgs.toArray());
        return Map.of("items",rows.stream().map(this::view).toList(),"total",total,"page",page,"size",size);
    }

    /** 公开端只返回启用讲解，且父景点必须已发布；下架景点的讲解一律不提供。 */
    public List<Map<String,Object>> published(long spotId) {
        var spot=db.queryForList("SELECT id,status FROM scenic_spot WHERE id=?",spotId);
        if(spot.isEmpty() || !"PUBLISHED".equals(spot.get(0).get("status")))throw Problem.missing();
        return db.queryForList("SELECT * FROM scenic_audio WHERE scenic_id=? AND status='ENABLED' ORDER BY sort_order,id",spotId).stream().map(row->{
            Map<String,Object> out=new LinkedHashMap<>();
            long audioId=((Number)row.get("id")).longValue();long asset=((Number)row.get("asset_id")).longValue();
            out.put("id",Long.toString(audioId));out.put("title",row.get("title"));out.put("transcript",row.get("transcript"));
            out.put("durationSeconds",row.get("duration_seconds"));out.put("mimeType",mime(asset));
            out.put("url",media.link(asset,"PUBLIC_AUDIO",0,audioId));return out;
        }).toList();    }

    private Map<String,Object> view(Map<String,Object> row) {
        var out=new LinkedHashMap<String,Object>();long id=((Number)row.get("id")).longValue();long asset=((Number)row.get("asset_id")).longValue();
        var file=db.queryForMap("SELECT mime_type,size_bytes,owner_admin_id,duration_seconds FROM file_asset WHERE id=?",asset);
        out.put("id",Long.toString(id));out.put("assetId",Long.toString(asset));out.put("title",row.get("title"));
        out.put("transcript",row.get("transcript"));out.put("durationSeconds",row.get("duration_seconds"));
        out.put("sortOrder",row.get("sort_order"));out.put("status",row.get("status"));out.put("version",row.get("version"));
        out.put("mimeType",file.get("mime_type"));out.put("sizeBytes",file.get("size_bytes"));
        out.put("createdAt",Api.date(row.get("created_at")));out.put("updatedAt",Api.date(row.get("updated_at")));
        out.put("previewUrl",media.link(asset,"PRIVATE",((Number)file.get("owner_admin_id")).longValue(),0));
        return out;
    }
    private String mime(long asset) { return db.queryForObject("SELECT mime_type FROM file_asset WHERE id=?",String.class,asset); }

    @Transactional public Map<String,Object> create(long spotId,AudioWrite in,long admin) {
        if(in.version()!=null)throw Problem.invalid("新建讲解不接受version");
        if(db.queryForObject("SELECT COUNT(*) FROM scenic_spot WHERE id=?",Integer.class,spotId)==0)throw Problem.missing();
        long asset=CatalogService.id(in.assetId());media.checkOwnedAudio(asset,admin);
        int duration=db.queryForObject("SELECT duration_seconds FROM file_asset WHERE id=?",Integer.class,asset);
        long id=insert(spotId,asset,in,duration,admin);
        db.update("UPDATE file_asset SET status='ACTIVE',updated_at=?,version=version+1 WHERE id=? AND status='TEMP'",Api.now(),asset);
        audit.write(admin,"AUDIO_CREATE","SCENIC_AUDIO",Long.toString(id),null,Map.of("title",in.title(),"status",in.status()),null);
        return detail(id,admin);
    }

    @Transactional public Map<String,Object> update(long audioId,AudioWrite in,long admin) {
        var rows=db.queryForList("SELECT * FROM scenic_audio WHERE id=? FOR UPDATE",audioId);
        if(rows.isEmpty())throw Problem.missing();var current=rows.get(0);
        int version=((Number)current.get("version")).intValue();
        if(in.version()==null)throw Problem.invalid("更新必须提供version");
        if(version!=in.version())throw new Problem(409,"VERSION_CONFLICT","数据已变化，请刷新后重试",Map.of("currentVersion",version));
        long oldAsset=((Number)current.get("asset_id")).longValue();long asset=CatalogService.id(in.assetId());
        if(asset!=oldAsset) {
            media.checkOwnedAudio(asset,admin);
            int duration=db.queryForObject("SELECT duration_seconds FROM file_asset WHERE id=?",Integer.class,asset);
            db.update("UPDATE scenic_audio SET asset_id=?,title=?,transcript=?,duration_seconds=?,sort_order=?,status=?,updated_at=?,version=version+1 WHERE id=?",asset,in.title().strip(),in.transcript().strip(),duration,in.sortOrder()==null?0:in.sortOrder(),in.status(),Api.now(),audioId);
            db.update("UPDATE file_asset SET status='ACTIVE',updated_at=?,version=version+1 WHERE id=? AND status='TEMP'",Api.now(),asset);
            // 被替换的旧音频若已无任何引用，先标记删除，再由清理任务移除文件。
            db.update("UPDATE file_asset SET status='DELETED',updated_at=?,version=version+1 WHERE id=? AND status='ACTIVE' AND (SELECT COUNT(*) FROM scenic_audio WHERE asset_id=?)=0",Api.now(),oldAsset,oldAsset);
        }else {
            db.update("UPDATE scenic_audio SET title=?,transcript=?,sort_order=?,status=?,updated_at=?,version=version+1 WHERE id=?",in.title().strip(),in.transcript().strip(),in.sortOrder()==null?0:in.sortOrder(),in.status(),Api.now(),audioId);
        }
        audit.write(admin,"AUDIO_UPDATE","SCENIC_AUDIO",Long.toString(audioId),Map.of("status",current.get("status"),"assetId",Long.toString(oldAsset)),Map.of("status",in.status(),"assetId",Long.toString(asset)),null);
        return detail(audioId,admin);
    }

    private long insert(long spotId,long asset,AudioWrite in,int duration,long admin) {
        KeyHolder key=new GeneratedKeyHolder();
        db.update(connection->{var ps=connection.prepareStatement("INSERT INTO scenic_audio(scenic_id,asset_id,title,transcript,duration_seconds,sort_order,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)",new String[]{"id"});Object[] values={spotId,asset,in.title().strip(),in.transcript().strip(),duration,in.sortOrder()==null?0:in.sortOrder(),in.status(),Api.now(),Api.now()};for(int i=0;i<values.length;i++)ps.setObject(i+1,values[i]);return ps;},key);
        return Objects.requireNonNull(key.getKey()).longValue();
    }
    private Map<String,Object> detail(long audioId,long admin) {
        var rows=db.queryForList("SELECT * FROM scenic_audio WHERE id=?",audioId);
        if(rows.isEmpty())throw Problem.missing();
        return view(rows.get(0));
    }
}
