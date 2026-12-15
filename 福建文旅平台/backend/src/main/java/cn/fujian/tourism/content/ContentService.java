package cn.fujian.tourism.content;

import cn.fujian.tourism.catalog.CatalogService;
import cn.fujian.tourism.common.*;
import cn.fujian.tourism.media.MediaService;
import com.fasterxml.jackson.databind.ObjectMapper;
import jakarta.validation.constraints.*;
import java.time.*;
import java.util.*;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

@Service
public class ContentService {
    private final JdbcTemplate db;private final CatalogService catalog;private final MediaService media;private final Audit audit;private final RichText rich;private final ObjectMapper json;private final BusinessClock clock;
    public ContentService(JdbcTemplate db,CatalogService catalog,MediaService media,Audit audit,RichText rich,ObjectMapper json,BusinessClock clock){this.db=db;this.catalog=catalog;this.media=media;this.audit=audit;this.rich=rich;this.json=json;this.clock=clock;}
    public record ArticleWrite(@NotBlank @Size(max=100) String title,@NotBlank @Pattern(regexp="NEWS|GUIDE") String category,@NotBlank @Size(max=300) String summary,@NotBlank String coverAssetId,@NotBlank @Size(max=30000) String content,@Min(1) Integer version) {}
    public record ActivityWrite(@NotBlank @Size(max=100) String title,String scenicId,@NotBlank @Size(max=32) String city,@NotBlank @Size(max=255) String location,@NotNull OffsetDateTime startAt,@NotNull OffsetDateTime endAt,@NotBlank String coverAssetId,@NotBlank @Size(max=30000) String content,@Min(1) Integer version) {}
    public static String table(String type){if("articles".equals(type))return "article";if("activities".equals(type))return "activity";throw Problem.missing();}
    public static String phase(LocalDateTime now,LocalDateTime start,LocalDateTime end){return now.isBefore(start)?"UPCOMING":now.isBefore(end)?"ONGOING":"ENDED";}
    private static LocalDateTime date(Object value){return value instanceof LocalDateTime t?t:((java.sql.Timestamp)value).toLocalDateTime();}
    private static LocalDateTime local(OffsetDateTime value){if(!value.getOffset().equals(ZoneOffset.ofHours(8)))throw Problem.invalid("活动日期时间须带+08:00时区");return value.toLocalDateTime();}
    public Map<String,Object> list(String type,Long admin,int page,int size,String keyword,String category,String city,String status,String phase) {
        return list(type,admin,page,size,keyword,category,city,status,phase,"");
    }
    public Map<String,Object> list(String type,Long admin,int page,int size,String keyword,String category,String city,String status,String phase,String scenicId) {
        boolean article=table(type).equals("article");
        if(page<1 || page>100000 || size<1 || size>50 || keyword.length()>50 || city.length()>32)throw Problem.invalid("查询参数不正确");
        if(!category.isEmpty() && !Set.of("NEWS","GUIDE").contains(category))throw Problem.invalid("资讯分类不正确");
        if(!status.isEmpty() && !Set.of("DRAFT","PUBLISHED","HIDDEN").contains(status))throw Problem.invalid("发布状态不正确");
        if(!phase.isEmpty() && !Set.of("UPCOMING","ONGOING","ENDED").contains(phase))throw Problem.invalid("活动阶段不正确");
        var args=new ArrayList<Object>();String where=admin==null?" WHERE status='PUBLISHED'":" WHERE 1=1";
        if(!keyword.isBlank()){where+=" AND title LIKE ? ESCAPE '!'";args.add("%"+keyword.trim().replace("!","!!").replace("%","!%").replace("_","!_")+"%");}
        if(!scenicId.isEmpty()){
            if(!article || admin!=null || !"GUIDE".equals(category))throw Problem.invalid("仅公开旅行攻略支持景点筛选");
            where+=" AND EXISTS (SELECT 1 FROM scenic_spot s WHERE s.id=? AND s.status='PUBLISHED' "
                    +"AND (LOCATE(s.name,article.title)>0 OR LOCATE(s.name,article.summary)>0))";
            args.add(CatalogService.id(scenicId));
        }
        if(article && !category.isEmpty()){where+=" AND category=?";args.add(category);}
        if(!article && !city.isEmpty()){where+=" AND city=?";args.add(city);}
        if(admin!=null && !status.isEmpty()){where+=" AND status=?";args.add(status);}
        var now=clock.now().withNano(0);
        if(!article && !phase.isEmpty()) {
            if(phase.equals("UPCOMING")){where+=" AND start_at>?";args.add(now);}
            if(phase.equals("ONGOING")){where+=" AND start_at<=? AND end_at>?";args.add(now);args.add(now);}
            if(phase.equals("ENDED")){where+=" AND end_at<=?";args.add(now);}
        }
        String table=table(type);long total=db.queryForObject("SELECT COUNT(*) FROM "+table+where,Long.class,args.toArray());args.add(size);args.add((page-1)*size);
        String order=admin!=null?"updated_at DESC,id DESC":article?"published_at DESC,id DESC":"start_at DESC,id DESC";
        return Map.of("items",db.queryForList("SELECT * FROM "+table+where+" ORDER BY "+order+" LIMIT ? OFFSET ?",args.toArray()).stream().map(row->view(type,row,admin,false,now)).toList(),"total",total,"page",page,"size",size);
    }
    private Map<String,Object> row(String type,long id,boolean lock){var rows=db.queryForList("SELECT * FROM "+table(type)+" WHERE id=?"+(lock?" FOR UPDATE":""),id);if(rows.isEmpty())throw Problem.missing();return rows.get(0);}
    public Map<String,Object> detail(String type,String id,Long admin){var row=row(type,CatalogService.id(id),false);if(admin==null && !"PUBLISHED".equals(row.get("status")))throw Problem.missing();return view(type,row,admin,true,clock.now().withNano(0));}
    private Map<String,Object> view(String type,Map<String,Object> row,Long admin,boolean detail,LocalDateTime now){
        boolean article=table(type).equals("article");long id=((Number)row.get("id")).longValue();String scope=admin!=null?"PRIVATE":article?"PUBLIC_ARTICLE":"PUBLIC_ACTIVITY";long subject=admin==null?0:admin;
        var out=new LinkedHashMap<String,Object>();out.put("id",Long.toString(id));out.put("title",row.get("title"));out.put("coverUrl",media.link(((Number)row.get("cover_asset_id")).longValue(),scope,subject,admin==null?id:0));
        if(article){out.put("category",row.get("category"));out.put("summary",row.get("summary"));out.put("publishedAt",Api.date(row.get("published_at")));out.put("viewCount",db.queryForObject("SELECT COUNT(*) FROM user_behavior WHERE target_type='ARTICLE' AND target_id=? AND dedupe_key IS NOT NULL",Long.class,id));}
        else{out.put("city",row.get("city"));out.put("location",row.get("location"));out.put("startAt",Api.date(row.get("start_at")));out.put("endAt",Api.date(row.get("end_at")));out.put("phase",phase(now,date(row.get("start_at")),date(row.get("end_at"))));if(detail){out.put("scenicId",row.get("scenic_id")==null?null:row.get("scenic_id").toString());out.put("publishedAt",Api.date(row.get("published_at")));}}
        if(detail)out.put("content",rich.render(row.get("content").toString(),asset->media.link(asset,scope,subject,admin==null?id:0)));
        if(admin!=null){out.put("status",row.get("status"));out.put("version",row.get("version"));out.put("createdAt",Api.date(row.get("created_at")));out.put("updatedAt",Api.date(row.get("updated_at")));if(detail){out.put("coverAssetId",row.get("cover_asset_id").toString());out.put("bodyAssetIds",bodyIds(row));}}
        return out;
    }
    private List<String> bodyIds(Map<String,Object> row){try{return json.readValue(row.get("body_asset_ids").toString(),json.getTypeFactory().constructCollectionType(List.class,String.class));}catch(Exception e){throw new IllegalStateException(e);}}
    private void version(Map<String,Object> row,Integer supplied){if(supplied==null)throw Problem.invalid("编辑必须提供version");int current=((Number)row.get("version")).intValue();if(supplied!=current)throw new Problem(409,"VERSION_CONFLICT","内容已更新，请重新加载",Map.of("currentVersion",current));}
    private String bind(String content,String cover,long admin){var body=rich.clean(content);var ids=new TreeSet<Long>();ids.add(CatalogService.id(cover));body.assetIds().forEach(value->ids.add(CatalogService.id(value)));for(long id:ids)media.checkOwned(id,admin);for(long id:ids)db.update("UPDATE file_asset SET status='ACTIVE',updated_at=?,version=version+1 WHERE id=?",Api.now(),id);return body.html();}
    private String idsJson(String html){try{return json.writeValueAsString(rich.clean(html).assetIds());}catch(com.fasterxml.jackson.core.JsonProcessingException e){throw new IllegalStateException(e);}}
    @Transactional public Map<String,Object> saveArticle(String id,ArticleWrite in,long admin){
        long key=id==null?0:CatalogService.id(id);Map<String,Object> before=id==null?null:row("articles",key,true);if(before!=null)version(before,in.version());else if(in.version()!=null)throw Problem.invalid("新建不接受version");
        String html=bind(in.content(),in.coverAssetId(),admin);var now=clock.now().withNano(0);
        if(id==null)key=catalog.insert("INSERT INTO article(title,category,summary,cover_asset_id,content,body_asset_ids,author_admin_id,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)",Arrays.asList(in.title().trim(),in.category(),in.summary().trim(),CatalogService.id(in.coverAssetId()),html,idsJson(html),admin,now,now));
        else db.update("UPDATE article SET title=?,category=?,summary=?,cover_asset_id=?,content=?,body_asset_ids=?,updated_at=?,version=version+1 WHERE id=?",in.title().trim(),in.category(),in.summary().trim(),CatalogService.id(in.coverAssetId()),html,idsJson(html),now,key);
        audit.write(admin,id==null?"ARTICLE_CREATE":"ARTICLE_UPDATE","ARTICLE",Long.toString(key),before==null?null:Map.of("version",before.get("version")),Map.of("title",in.title()),null);return detail("articles",Long.toString(key),admin);
    }
    @Transactional public Map<String,Object> saveActivity(String id,ActivityWrite in,long admin){
        var start=local(in.startAt());var end=local(in.endAt());if(!end.isAfter(start))throw Problem.invalid("结束时间须晚于开始时间");
        Long scenic=in.scenicId()==null?null:CatalogService.id(in.scenicId());
        // 先锁父景点，再锁内容，再按编号锁图片；发布／下架与绑定具有确定先后。
        if(scenic!=null && db.queryForList("SELECT id FROM scenic_spot WHERE id=? FOR SHARE",scenic).isEmpty())throw Problem.missing();
        long key=id==null?0:CatalogService.id(id);var before=id==null?null:row("activities",key,true);if(before!=null)version(before,in.version());else if(in.version()!=null)throw Problem.invalid("新建不接受version");
        String html=bind(in.content(),in.coverAssetId(),admin);var now=clock.now().withNano(0);
        if(id==null)key=catalog.insert("INSERT INTO activity(title,scenic_id,city,location,start_at,end_at,cover_asset_id,content,body_asset_ids,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)",Arrays.asList(in.title().trim(),scenic,in.city().trim(),in.location().trim(),start,end,CatalogService.id(in.coverAssetId()),html,idsJson(html),now,now));
        else db.update("UPDATE activity SET title=?,scenic_id=?,city=?,location=?,start_at=?,end_at=?,cover_asset_id=?,content=?,body_asset_ids=?,updated_at=?,version=version+1 WHERE id=?",in.title().trim(),scenic,in.city().trim(),in.location().trim(),start,end,CatalogService.id(in.coverAssetId()),html,idsJson(html),now,key);
        audit.write(admin,id==null?"ACTIVITY_CREATE":"ACTIVITY_UPDATE","ACTIVITY",Long.toString(key),before==null?null:Map.of("version",before.get("version")),Map.of("title",in.title()),null);return detail("activities",Long.toString(key),admin);
    }
    @Transactional public Map<String,Object> status(String type,String id,CatalogService.StatusWrite in,long admin){
        long key=CatalogService.id(id);var current=row(type,key,true);version(current,in.version());
        if("HIDDEN".equals(in.status()) && (in.reason()==null || in.reason().isBlank()))throw Problem.invalid("下架时请填写原因");
        if(!in.status().equals(current.get("status"))) {
            if("PUBLISHED".equals(in.status())){var ids=new TreeSet<Long>();ids.add(((Number)current.get("cover_asset_id")).longValue());bodyIds(current).forEach(value->ids.add(CatalogService.id(value)));for(long asset:ids)if(db.queryForObject("SELECT COUNT(*) FROM file_asset WHERE id=? AND status='ACTIVE' AND purpose='RESOURCE_IMAGE'",Integer.class,asset)==0)throw Problem.invalid("内容图片不可用");}
            var now=clock.now().withNano(0);db.update("UPDATE "+table(type)+" SET status=?,published_at=CASE WHEN ?='PUBLISHED' THEN ? ELSE published_at END,updated_at=?,version=version+1 WHERE id=?",in.status(),in.status(),now,now,key);
            audit.write(admin,table(type).toUpperCase(Locale.ROOT)+"_STATUS",table(type).toUpperCase(Locale.ROOT),Long.toString(key),Map.of("status",current.get("status"),"version",current.get("version")),Map.of("status",in.status()),in.reason());
        }
        return detail(type,id,admin);
    }
}
