package cn.fujian.tourism.booking;

import cn.fujian.tourism.media.MediaService;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.io.IOException;
import java.util.*;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.core.namedparam.NamedParameterJdbcTemplate;

/** 在当前页的资源集合中核对快照，已下架或更换的封面不再签发链接。 */
final class OrderCovers {
    private record Cover(String scope, long resource, long asset, long hotel) {}
    private final NamedParameterJdbcTemplate db;
    private final ObjectMapper json;
    private final MediaService media;

    OrderCovers(JdbcTemplate jdbc, ObjectMapper json, MediaService media) {
        this.db = new NamedParameterJdbcTemplate(jdbc);
        this.json = json;
        this.media = media;
    }

    private static long id(Map<String,Object> snap, String key) {
        try { return Long.parseLong(Objects.toString(snap.get(key),"")); }
        catch (NumberFormatException ignored) { return 0; }
    }

    List<String> links(List<Map<String,Object>> snapshots) {
        Set<Long> spots = new HashSet<>(), hotels = new HashSet<>(), rooms = new HashSet<>();
        var requested = new ArrayList<Cover>();
        for (var snap : snapshots) {
            long asset=id(snap,"coverAssetId"), spot=id(snap,"scenicId"), hotel=id(snap,"hotelId"), room=id(snap,"roomTypeId");
            String scope=Objects.toString(snap.get("coverScope"),"PUBLIC_HOTEL");
            if (asset > 0 && spot > 0) {
                spots.add(spot);
                requested.add(new Cover("PUBLIC",spot,asset,0));
            } else if (asset > 0 && hotel > 0 && room > 0 && scope.equals("PUBLIC_ROOM")) {
                rooms.add(room);
                requested.add(new Cover(scope,room,asset,hotel));
            } else if (asset > 0 && hotel > 0 && scope.equals("PUBLIC_HOTEL")) {
                hotels.add(hotel);
                requested.add(new Cover(scope,hotel,asset,hotel));
            } else requested.add(null);
        }
        var visible = new HashSet<Cover>();
        if (!spots.isEmpty()) db.query("""
            SELECT id,cover_asset_id FROM scenic_spot WHERE status='PUBLISHED' AND id IN (:ids)
            """,Map.of("ids",spots),r->{visible.add(new Cover("PUBLIC",r.getLong(1),r.getLong(2),0));});
        if (!rooms.isEmpty()) db.query("""
            SELECT r.id,r.cover_asset_id,r.hotel_id FROM room_type r JOIN hotel h ON h.id=r.hotel_id
            WHERE h.status='PUBLISHED' AND r.status='ENABLED' AND r.id IN (:ids)
            """,Map.of("ids",rooms),r->{visible.add(new Cover("PUBLIC_ROOM",r.getLong(1),r.getLong(2),r.getLong(3)));});
        if (!hotels.isEmpty()) db.query("""
            SELECT id,cover_asset_id,gallery_asset_ids FROM hotel WHERE status='PUBLISHED' AND id IN (:ids)
            """,Map.of("ids",hotels),r->{
                long hotel=r.getLong(1);
                visible.add(new Cover("PUBLIC_HOTEL",hotel,r.getLong(2),hotel));
                try {
                    for (var asset : json.readTree(r.getString(3))) {
                        if (asset.isTextual()) visible.add(new Cover("PUBLIC_HOTEL",hotel,asset.asLong(),hotel));
                    }
                } catch (IOException e) { throw new IllegalStateException("酒店相册数据无法读取",e); }
            });
        return requested.stream().map(c -> visible.contains(c) ? media.link(c.asset,c.scope,0,c.resource) : null).toList();
    }
}
