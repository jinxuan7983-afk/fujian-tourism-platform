package cn.fujian.tourism.media;

import cn.fujian.tourism.common.Api;
import cn.fujian.tourism.common.Problem;
import java.io.IOException;
import java.nio.file.Files;
import java.time.LocalDateTime;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;
import org.springframework.transaction.support.TransactionTemplate;

@Service
public class MediaCleanupService {
    private static final Logger LOG=LoggerFactory.getLogger(MediaCleanupService.class);
    private final JdbcTemplate db;private final TransactionTemplate tx;private final MediaService media;private final boolean enabled;
    public MediaCleanupService(JdbcTemplate db,TransactionTemplate tx,MediaService media,@Value("${app.media-cleanup-enabled:true}") boolean enabled) {
        this.db=db;this.tx=new TransactionTemplate(tx.getTransactionManager());
        this.tx.setPropagationBehavior(org.springframework.transaction.TransactionDefinition.PROPAGATION_REQUIRES_NEW);
        this.media=media;this.enabled=enabled;
    }

    @Scheduled(fixedDelayString="${app.media-cleanup-delay-ms:3600000}",initialDelayString="${app.media-cleanup-initial-delay-ms:3600000}")
    public void sweep() {
        if(!enabled)return;
        var cutoff=Api.now().minusHours(24);
        var candidates=db.queryForList("SELECT id FROM file_asset WHERE ((owner_type='ADMIN' AND purpose IN ('RESOURCE_IMAGE','AUDIO')) OR (owner_type='USER' AND purpose IN ('AVATAR','NOTE_IMAGE'))) AND ((status='TEMP' AND created_at<=?) OR (status='DELETED' AND purged_at IS NULL)) ORDER BY id LIMIT 100",Long.class,cutoff);
        for(long id:candidates)try { cleanOne(id,cutoff); }catch(RuntimeException e) { LOG.warn("媒体清理失败 assetId={}，等待下轮重试",id); }
    }

    public boolean cleanOne(long id,LocalDateTime cutoff) {
        String storage=tx.execute(status->{
            var rows=db.queryForList("SELECT * FROM file_asset WHERE id=? FOR UPDATE",id);
            if(rows.isEmpty())return null;var asset=rows.get(0);
            boolean supported="ADMIN".equals(asset.get("owner_type")) && java.util.Set.of("RESOURCE_IMAGE","AUDIO").contains(asset.get("purpose")) || "USER".equals(asset.get("owner_type")) && java.util.Set.of("AVATAR","NOTE_IMAGE").contains(asset.get("purpose"));
            if(!supported)return null;
            String state=asset.get("status").toString();
            if(state.equals("ACTIVE") || asset.get("purged_at")!=null)return null;
            if(!state.equals("DELETED")) {
                if(!state.equals("TEMP"))return null;
                Object created=asset.get("created_at");LocalDateTime time=created instanceof LocalDateTime value?value:((java.sql.Timestamp)created).toLocalDateTime();
                if(time.isAfter(cutoff))return null;
            }
            String key=asset.get("storage_key").toString();
            try { var file=media.storagePath(key);if(Files.isSymbolicLink(file) || (Files.exists(file) && !Files.isRegularFile(file)))return null; }catch(Problem invalidKey) { return null; }
            // 检查当前已实现的全部引用，包括草稿、下架内容与用户头像；后续内容模块须扩展此注册点。
            if(db.queryForObject("SELECT COUNT(*) FROM scenic_spot WHERE cover_asset_id=? OR JSON_CONTAINS(gallery_asset_ids,JSON_QUOTE(?))",Integer.class,id,Long.toString(id))>0)return null;
            if(db.queryForObject("SELECT COUNT(*) FROM hotel WHERE cover_asset_id=? OR JSON_CONTAINS(gallery_asset_ids,JSON_QUOTE(?))",Integer.class,id,Long.toString(id))>0)return null;
            if(db.queryForObject("SELECT COUNT(*) FROM room_type WHERE cover_asset_id=?",Integer.class,id)>0)return null;
            if(db.queryForObject("SELECT COUNT(*) FROM scenic_audio WHERE asset_id=?",Integer.class,id)>0)return null;
            if(db.queryForObject("SELECT COUNT(*) FROM app_user WHERE avatar_asset_id=?",Integer.class,id)>0)return null;
            if(db.queryForObject("SELECT COUNT(*) FROM note_image WHERE asset_id=?",Integer.class,id)>0)return null;
            if(db.queryForObject("SELECT COUNT(*) FROM booking_order WHERE JSON_UNQUOTE(JSON_EXTRACT(product_snapshot,'$.coverAssetId'))=?",Integer.class,Long.toString(id))>0)return null;
            for(String table:java.util.List.of("article","activity"))if(db.queryForObject("SELECT COUNT(*) FROM "+table+" WHERE cover_asset_id=? OR JSON_CONTAINS(body_asset_ids,JSON_QUOTE(?))",Integer.class,id,Long.toString(id))>0)return null;
            if(state.equals("TEMP"))db.update("UPDATE file_asset SET status='DELETED',updated_at=?,version=version+1 WHERE id=?",Api.now(),id);
            return key;
        });
        if(storage==null)return false;
        // 先提交不可再绑定的DELETED状态，再删除单个文件；失败保留purged_at为空以便重试。
        try { Files.deleteIfExists(media.storagePath(storage)); }
        catch(IOException e) { throw new IllegalStateException("媒体文件清理失败",e); }
        tx.execute(status->db.update("UPDATE file_asset SET purged_at=?,updated_at=?,version=version+1 WHERE id=? AND status='DELETED' AND purged_at IS NULL",Api.now(),Api.now(),id));
        return true;
    }
}
