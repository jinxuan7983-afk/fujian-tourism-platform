package cn.fujian.tourism.recommendation;

import cn.fujian.tourism.common.*;
import cn.fujian.tourism.catalog.SpotOfferService;
import cn.fujian.tourism.media.MediaService;
import java.time.LocalDateTime;
import java.util.*;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.*;

/** 同一只读快照内计算，公式见06文档7.2–7.3；不读取未计数回执。 */
@Service
public class RecommendationService {
    private final JdbcTemplate db;
    private final BusinessClock clock;
    private final MediaService media;
    private final SpotOfferService offers;
    public RecommendationService(JdbcTemplate db,BusinessClock clock,MediaService media,SpotOfferService offers){this.offers=offers;this.db=db;this.clock=clock;this.media=media;}
    public static double heat(long views,long favorites){return Math.log1p(views)+2*Math.log1p(favorites);}

    @Transactional(readOnly=true,isolation=Isolation.REPEATABLE_READ)
    public List<Map<String,Object>> recommend(Long user,int limit){
        if(limit<1 || limit>20)throw Problem.invalid("推荐数量须为1至20");
        LocalDateTime end=clock.now(),start=end.minusDays(30);
        var candidates=db.queryForList("SELECT s.id,s.name,s.city,s.summary,s.category_id,c.name category_name,s.cover_asset_id FROM scenic_spot s JOIN scenic_category c ON c.id=s.category_id WHERE s.status='PUBLISHED' ORDER BY s.id");
        var tags=new HashMap<Long,List<Long>>();
        db.queryForList("SELECT st.scenic_id,st.tag_id FROM scenic_tag st JOIN resource_tag t ON t.id=st.tag_id AND t.status='ENABLED' ORDER BY st.scenic_id,st.tag_id").forEach(r->tags.computeIfAbsent(number(r,"scenic_id"),k->new ArrayList<>()).add(number(r,"tag_id")));
        var views=new HashMap<Long,Long>();
        db.queryForList("SELECT b.target_id,COUNT(*) n FROM user_behavior b JOIN scenic_spot s ON s.id=b.target_id AND s.status='PUBLISHED' WHERE b.target_type='SPOT' AND b.dedupe_key IS NOT NULL AND b.created_at>=? AND b.created_at<? GROUP BY b.target_id",start,end).forEach(r->views.put(number(r,"target_id"),number(r,"n")));
        var favorites=new HashMap<Long,Long>();
        db.queryForList("SELECT scenic_id,COUNT(*) n FROM scenic_favorite GROUP BY scenic_id").forEach(r->favorites.put(number(r,"scenic_id"),number(r,"n")));
        var preference=new HashMap<Long,Double>();var favoriteTags=new HashSet<Long>();var viewedTags=new HashSet<Long>();
        if(user!=null){
            // 会话时区固定+08:00，DATE分组就是Asia/Shanghai自然日。上限在分摊标签权重之前计算。
            var daily=db.queryForList("SELECT target_id,LEAST(COUNT(*),5) n FROM user_behavior WHERE user_id=? AND target_type='SPOT' AND dedupe_key IS NOT NULL AND created_at>=? AND created_at<? GROUP BY target_id,DATE(created_at) ORDER BY target_id,DATE(created_at)",user,start,end);
            for(var row:daily)addWeight(preference,viewedTags,tags.get(number(row,"target_id")),number(row,"n"));
            for(var row:db.queryForList("SELECT scenic_id FROM scenic_favorite WHERE user_id=? ORDER BY scenic_id",user))addWeight(preference,favoriteTags,tags.get(number(row,"scenic_id")),5);
        }
        var averages=new HashMap<Long,Double>();var heats=new HashMap<Long,Double>();double maxP=0,maxH=0;
        for(var row:candidates){
            long id=number(row,"id");var enabled=tags.getOrDefault(id,List.of());
            double p=enabled.stream().mapToDouble(tag->preference.getOrDefault(tag,0d)).average().orElse(0);
            double h=heat(views.getOrDefault(id,0L),favorites.getOrDefault(id,0L));
            averages.put(id,p);heats.put(id,h);maxP=Math.max(maxP,p);maxH=Math.max(maxH,h);
        }
        final double preferenceMax=maxP,heatMax=maxH;
        var ranked=new ArrayList<Map<String,Object>>();
        for(var row:candidates){
            long id=number(row,"id");var enabled=tags.getOrDefault(id,List.of());double rawHeat=heats.get(id);
            double p=preferenceMax==0?0:averages.get(id)/preferenceMax,h=heatMax==0?0:rawHeat/heatMax;
            double score=preferenceMax>0?.7*p+.3*h:h;
            String reason=enabled.stream().anyMatch(favoriteTags::contains)?"FAVORITE_RELATED":enabled.stream().anyMatch(viewedTags::contains)?"TAG_PREFERENCE":rawHeat>0?"HOT":"DISCOVERY";
            var spot=new LinkedHashMap<String,Object>();spot.put("id",Long.toString(id));spot.put("name",row.get("name"));spot.put("city",row.get("city"));spot.put("summary",row.get("summary"));spot.put("categoryId",row.get("category_id").toString());spot.put("categoryName",row.get("category_name"));
            spot.put("coverUrl",media.link(number(row,"cover_asset_id"),"PUBLIC",0,id));spot.put("startingPriceCents",null);
            ranked.add(Map.of("spot",spot,"reasonCode",reason,"reasonText",switch(reason){case "FAVORITE_RELATED"->"与你收藏的风景有相同特色";case "TAG_PREFERENCE"->"根据你近期浏览的景点特色推荐";case "HOT"->"近期受到旅人关注";default->"为你发现福建景点";},"score",Math.min(1d,Math.max(0d,score))));
        }
        ranked.sort(Comparator.<Map<String,Object>>comparingDouble(r->((Number)r.get("score")).doubleValue()).reversed().thenComparingLong(r->Long.parseLong(((Map<?,?>)r.get("spot")).get("id").toString())));
        var selected=ranked.stream().limit(limit).toList();
        @SuppressWarnings("unchecked")
        var spots=selected.stream().map(item->(Map<String,Object>)item.get("spot")).toList();
        offers.populate(spots);
        return selected;
    }
    private static long number(Map<String,Object> row,String key){return ((Number)row.get(key)).longValue();}
    private static void addWeight(Map<Long,Double> preference,Set<Long> reasons,List<Long> tags,double weight){
        if(tags==null || tags.isEmpty())return;
        for(long tag:tags){preference.merge(tag,weight/tags.size(),Double::sum);reasons.add(tag);}
    }
}
