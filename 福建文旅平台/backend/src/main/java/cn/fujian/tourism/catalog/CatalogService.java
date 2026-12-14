package cn.fujian.tourism.catalog;

import cn.fujian.tourism.auth.AuthService;
import cn.fujian.tourism.common.*;
import cn.fujian.tourism.media.MediaService;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.util.*;
import java.math.BigDecimal;
import org.springframework.jdbc.core.*;
import org.springframework.jdbc.support.*;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Transactional;
import jakarta.validation.constraints.*;

@Service
public class CatalogService {
    private final JdbcTemplate db; private final SpotMapper mapper; private final SpotOfferService offers; private final MediaService media;
    private final ObjectMapper json; private final Audit audit;
    public CatalogService(JdbcTemplate db,SpotMapper mapper,MediaService media,ObjectMapper json,Audit audit,SpotOfferService offers) { this.offers=offers;this.db=db;this.mapper=mapper;this.media=media;this.json=json;this.audit=audit; }
    public record SpotWrite(@NotBlank String categoryId,@NotBlank @Size(max=100) String name,
        @NotBlank @Size(max=32) String city,@NotBlank @Size(max=255) String address,
        @NotNull @DecimalMin("-90") @DecimalMax("90") BigDecimal latitude,
        @NotNull @DecimalMin("-180") @DecimalMax("180") BigDecimal longitude,
        @NotBlank @Size(max=500) String summary,@NotBlank @Size(max=30000) String description,
        @NotBlank @Size(max=255) String openHours,@Size(max=5000) String foodIntro,
        @NotBlank String coverAssetId,@NotNull @Size(max=9) List<String> galleryAssetIds,
        @NotNull @Size(max=10) List<String> tagIds,@Min(1) Integer version) {}
    public record StatusWrite(@NotNull @Min(1) Integer version,@NotBlank @Pattern(regexp="DRAFT|PUBLISHED|HIDDEN") String status,@Size(max=255) String reason) {}
    public record TaxonomyWrite(@NotBlank @Size(max=32) String name,Integer sortOrder,
        @NotBlank @Pattern(regexp="ENABLED|DISABLED") String status,@Min(1) Integer version) {}
    public static long id(String value) {
        try { long id=Long.parseLong(value);if(id<=0)throw new NumberFormatException();return id; }
        catch(Exception e) { throw Problem.invalid("编号格式不正确"); }
    }
    private List<String> ids(String value) {
        try { return json.readValue(value,json.getTypeFactory().constructCollectionType(List.class,String.class)); }
        catch(Exception e) { throw new IllegalStateException("图片引用数据不正确",e); }
    }
    public Map<String,Object> list(Long viewer,int page,int size,String keyword,String city,String categoryId,String status,String sort) {
        return list(viewer,page,size,keyword,city,categoryId,status,sort,null);
    }
    public Map<String,Object> list(Long viewer,int page,int size,String keyword,String city,String categoryId,String status,String sort,String requestKey) {
        boolean admin=viewer!=null;
        String creationKey=creationKey(requestKey);
        if(creationKey!=null && !admin)throw Problem.invalid("只有管理员可核对景点创建请求号");
        if(page<1 || page>100000 || size<1 || size>50)throw Problem.invalid("分页范围不正确");
        if(keyword.length()>50 || city.length()>32)throw Problem.invalid("筛选条件过长");
        if(!Set.of("HOT","NAME").contains(sort))throw Problem.invalid("排序参数不正确");
        StringBuilder where=new StringBuilder(" WHERE 1=1");var args=new ArrayList<Object>();
        if(!admin)where.append(" AND s.status='PUBLISHED'");
        else if(!status.isBlank()) { if(!Set.of("DRAFT","PUBLISHED","HIDDEN").contains(status))throw Problem.invalid("状态不正确");where.append(" AND s.status=?");args.add(status); }
        if(!keyword.isBlank()) { where.append(" AND (s.name LIKE ? ESCAPE '!' OR s.summary LIKE ? ESCAPE '!')");String pattern="%"+keyword.replace("!","!!").replace("%","!%").replace("_","!_")+"%";args.add(pattern);args.add(pattern); }
        if(!city.isBlank()){where.append(" AND s.city=?");args.add(city);}
        if(!categoryId.isBlank()){where.append(" AND s.category_id=?");args.add(id(categoryId));}
        if(creationKey!=null){where.append(" AND s.creation_admin_id=? AND s.creation_key=?");args.add(viewer);args.add(creationKey);}
        long total=db.queryForObject("SELECT COUNT(*) FROM scenic_spot s"+where,Long.class,args.toArray());
        String order=admin?"s.updated_at DESC,s.id DESC":sort.equals("NAME")?"s.name ASC,s.id ASC":"COALESCE(v.views,0) DESC,s.id ASC";
        var queryArgs=new ArrayList<>(args);queryArgs.add(size);queryArgs.add((page-1)*size);
        String join=(!admin && sort.equals("HOT"))?" LEFT JOIN (SELECT target_id,COUNT(*) views FROM user_behavior WHERE target_type='SPOT' AND dedupe_key IS NOT NULL AND created_at>=DATE_SUB(NOW(),INTERVAL 30 DAY) GROUP BY target_id) v ON v.target_id=s.id":"";
        var rows=db.queryForList("SELECT s.*, c.name AS category_label FROM scenic_spot s LEFT JOIN scenic_category c ON c.id=s.category_id"+join+where+" ORDER BY "+order+" LIMIT ? OFFSET ?",queryArgs.toArray());
        var result=new LinkedHashMap<String,Object>();
        var items=rows.stream().map(row->view(row,viewer,false)).toList();
        if(!admin)offers.populate(items);
        result.put("items",items);
        result.put("total",total);result.put("page",page);result.put("size",size);
        if(creationKey!=null)result.put("creationKey",creationKey);
        return result;
    }
    public Map<String,Object> detail(String spotId,Long viewer) {
        // BaseMapper读取实体，列表和跨表更新使用同一数据源下的参数化SQL。
        Spot spot=mapper.selectOneById(id(spotId));
        if(spot==null || (viewer==null && !"PUBLISHED".equals(spot.status)))throw Problem.missing();
        var result=view(row(spot.id,false),viewer,true);
        if(viewer==null){
            offers.populate(List.of(result));
            result.put("hasAudio",db.queryForObject("SELECT EXISTS(SELECT 1 FROM scenic_audio WHERE scenic_id=? AND status='ENABLED')",Boolean.class,spot.id));
        }
        return result;
    }
    private Map<String,Object> row(long id,boolean lock) {
        var rows=db.queryForList("SELECT * FROM scenic_spot WHERE id=?"+(lock?" FOR UPDATE":""),id);
        if(rows.isEmpty())throw Problem.missing();return rows.get(0);
    }
    private Map<String,Object> view(Map<String,Object> r,Long viewer,boolean detail) {
        boolean admin=viewer!=null;
        String spotId=r.get("id").toString();long cover=((Number)r.get("cover_asset_id")).longValue();
        var out=new LinkedHashMap<String,Object>();
        for(String key:List.of("name","city","address","latitude","longitude","summary","description"))out.put(key,r.get(key));
        out.put("id",spotId);out.put("categoryId",r.get("category_id").toString());
        out.put("categoryName",r.containsKey("category_label")?r.get("category_label"):db.queryForObject("SELECT name FROM scenic_category WHERE id=?",String.class,r.get("category_id")));
        out.put("coverUrl",media.link(cover,admin?"PRIVATE":"PUBLIC",admin?viewer:0,admin?0:id(spotId)));
        out.put("startingPriceCents",null);out.put("favorite",false);out.put("version",r.get("version"));
        out.put("openHours",r.get("open_hours"));out.put("foodIntro",r.get("food_intro"));
        List<String> gallery=ids(r.get("gallery_asset_ids").toString());
        if(detail || admin){
            out.put("galleryUrls",gallery.stream().map(a->media.link(id(a),admin?"PRIVATE":"PUBLIC",admin?viewer:0,admin?0:id(spotId))).toList());
            out.put("tags",db.queryForList("SELECT t.* FROM resource_tag t JOIN scenic_tag st ON st.tag_id=t.id WHERE st.scenic_id=? AND t.status='ENABLED' ORDER BY t.id",r.get("id")).stream().map(this::taxonomyView).toList());
        }
        if(admin){out.put("coverAssetId",Long.toString(cover));out.put("galleryAssetIds",gallery);out.put("status",r.get("status"));out.put("createdAt",Api.date(r.get("created_at")));out.put("updatedAt",Api.date(r.get("updated_at")));out.put("tagIds",db.queryForList("SELECT tag_id FROM scenic_tag WHERE scenic_id=? ORDER BY tag_id",r.get("id")).stream().map(t->t.get("tag_id").toString()).toList());}
        return out;
    }
    private void validate(SpotWrite in,long admin) {
        if(!Set.of("福州","厦门","泉州","漳州","莆田","三明","南平","龙岩","宁德").contains(in.city()))throw Problem.invalid("请选择福建省城市");
        if(db.queryForObject("SELECT COUNT(*) FROM scenic_category WHERE id=?",Integer.class,id(in.categoryId()))==0)throw Problem.invalid("分类不存在");
        var images=new ArrayList<>(in.galleryAssetIds());images.add(in.coverAssetId());
        if(new HashSet<>(in.galleryAssetIds()).size()!=in.galleryAssetIds().size() || new HashSet<>(in.tagIds()).size()!=in.tagIds().size())throw Problem.invalid("图片或标签不能重复");
        images.stream().map(CatalogService::id).distinct().sorted().forEach(asset->media.checkOwned(asset,admin));
        for(String tag:in.tagIds())if(db.queryForObject("SELECT COUNT(*) FROM resource_tag WHERE id=? AND status='ENABLED'",Integer.class,id(tag))==0)throw Problem.invalid("标签不存在或已停用");
    }
    private String creationKey(String key) {
        if(key==null)return null;
        if(!key.matches("(?i)[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}"))throw Problem.invalid("景点创建请求号格式不正确");
        return key.toLowerCase(Locale.ROOT);
    }
    @Transactional(isolation=Isolation.READ_COMMITTED)
    public Map<String,Object> create(SpotWrite in,long admin,String requestKey) {
        String key=creationKey(requestKey);
        if(in.version()!=null)throw Problem.invalid("新建景点不接受version");
        if(key==null)return save(null,in,admin,null,null);
        String hash=creationHash(in);
        // Lock one author so parallel saves read the committed receipt before creating another draft.
        db.queryForObject("SELECT id FROM admin_user WHERE id=? FOR UPDATE",Long.class,admin);
        var prior=db.queryForList("SELECT id,creation_hash FROM scenic_spot WHERE creation_admin_id=? AND creation_key=?",admin,key);
        if(!prior.isEmpty()) {
            if(!hash.equals(prior.get(0).get("creation_hash")))throw new Problem(409,"IDEMPOTENCY_CONFLICT","同一请求号的景点资料不一致");
            return detail(prior.get(0).get("id").toString(),admin);
        }
        return save(null,in,admin,key,hash);
    }
    private String creationHash(SpotWrite in) {
        var fields=Arrays.asList(id(in.categoryId()),in.name().strip(),in.city(),in.address().strip(),
                in.latitude().stripTrailingZeros(),in.longitude().stripTrailingZeros(),in.summary().strip(),
                in.description().strip(),in.openHours().strip(),in.foodIntro(),id(in.coverAssetId()),
                in.galleryAssetIds(),in.tagIds().stream().map(CatalogService::id).sorted().toList());
        try {return AuthService.sha(json.writeValueAsBytes(fields));}
        catch(com.fasterxml.jackson.core.JsonProcessingException e) {throw new IllegalStateException(e);}
    }
    @Transactional public Map<String,Object> save(String spotId,SpotWrite in,long admin) {
        return save(spotId,in,admin,null,null);
    }
    private Map<String,Object> save(String spotId,SpotWrite in,long admin,String creationKey,String creationHash) {
        validate(in,admin);Map<String,Object> previous=null;
        long key;
        String gallery;try{gallery=json.writeValueAsString(in.galleryAssetIds());}catch(Exception e){throw new IllegalStateException(e);}
        var values=new ArrayList<Object>(Arrays.asList(id(in.categoryId()),in.name().strip(),in.city(),in.address().strip(),in.latitude(),in.longitude(),in.summary().strip(),in.description().strip(),in.openHours().strip(),in.foodIntro(),id(in.coverAssetId()),gallery));
        if(spotId==null){
            if(in.version()!=null)throw Problem.invalid("新建景点不接受version");
            values.add(Api.now());values.add(Api.now());
            values.add(creationKey==null?null:admin);values.add(creationKey);values.add(creationHash);
            key=insert("INSERT INTO scenic_spot(category_id,name,city,address,latitude,longitude,summary,description,open_hours,food_intro,cover_asset_id,gallery_asset_ids,created_at,updated_at,creation_admin_id,creation_key,creation_hash) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",values);
        }else{
            key=id(spotId);previous=row(key,true);checkVersion(previous,in.version());
            values.add(Api.now());values.add(key);
            db.update("UPDATE scenic_spot SET category_id=?,name=?,city=?,address=?,latitude=?,longitude=?,summary=?,description=?,open_hours=?,food_intro=?,cover_asset_id=?,gallery_asset_ids=?,updated_at=?,version=version+1 WHERE id=?",values.toArray());
            db.update("DELETE FROM scenic_tag WHERE scenic_id=?",key);
        }
        for(String tag:in.tagIds())db.update("INSERT INTO scenic_tag(scenic_id,tag_id,created_at,updated_at) VALUES (?,?,?,?)",key,id(tag),Api.now(),Api.now());
        var images=new HashSet<>(in.galleryAssetIds());images.add(in.coverAssetId());
        for(String asset:images)db.update("UPDATE file_asset SET status='ACTIVE',updated_at=?,version=version+1 WHERE id=? AND status='TEMP'",Api.now(),id(asset));
        audit.write(admin,previous==null?"SPOT_CREATE":"SPOT_UPDATE","SPOT",Long.toString(key),previous==null?null:Map.of("version",previous.get("version"),"status",previous.get("status")),Map.of("name",in.name()),null);
        return detail(Long.toString(key),admin);
    }
    @Transactional public Map<String,Object> status(String spotId,StatusWrite in,long admin) {
        long key=id(spotId);var current=row(key,true);checkVersion(current,in.version());
        if("HIDDEN".equals(in.status()) && (in.reason()==null || in.reason().isBlank()))throw Problem.invalid("下架时请填写原因");
        if("PUBLISHED".equals(in.status())) {
            if(db.queryForObject("SELECT COUNT(*) FROM scenic_category WHERE id=? AND status='ENABLED'",Integer.class,current.get("category_id"))==0)throw Problem.invalid("所属分类已停用");
            var all=ids(current.get("gallery_asset_ids").toString());all.add(current.get("cover_asset_id").toString());
            for(String a:all)if(db.queryForObject("SELECT COUNT(*) FROM file_asset WHERE id=? AND status='ACTIVE' AND purpose='RESOURCE_IMAGE'",Integer.class,id(a))==0)throw Problem.invalid("景点图片不可用");
        }
        db.update("UPDATE scenic_spot SET status=?,updated_at=?,version=version+1 WHERE id=?",in.status(),Api.now(),key);
        audit.write(admin,"SPOT_STATUS","SPOT",spotId,Map.of("status",current.get("status")),Map.of("status",in.status()),in.reason());
        return detail(spotId,admin);
    }
    public Object taxonomy(String type,boolean admin,int page,int size,String keyword,String status) {
        String table=type.equals("categories")?"scenic_category":"resource_tag";
        if(page<1 || page>100000 || size<1 || size>50 || keyword.length()>50)throw Problem.invalid("查询参数不正确");
        String where=admin?" WHERE name LIKE ? ESCAPE '!'":" WHERE status='ENABLED' AND name LIKE ? ESCAPE '!'";
        var params=new ArrayList<Object>();params.add("%"+keyword.trim().replace("!","!!").replace("%","!%").replace("_","!_")+"%");
        if(admin && !status.isBlank()){if(!Set.of("ENABLED","DISABLED").contains(status))throw Problem.invalid("状态不正确");where+=" AND status=?";params.add(status);}
        String order=type.equals("categories")?"sort_order,id":"id";
        if(!admin)return db.queryForList("SELECT * FROM "+table+where+" ORDER BY "+order,params.toArray()).stream().map(this::taxonomyView).toList();
        long count=db.queryForObject("SELECT COUNT(*) FROM "+table+where,Long.class,params.toArray());params.add(size);params.add((page-1)*size);
        return Map.of("items",db.queryForList("SELECT * FROM "+table+where+" ORDER BY "+order+" LIMIT ? OFFSET ?",params.toArray()).stream().map(this::taxonomyView).toList(),"page",page,"size",size,"total",count);
    }
    private Map<String,Object> taxonomyView(Map<String,Object> row) {
        var out=new LinkedHashMap<String,Object>();out.put("id",row.get("id").toString());out.put("name",row.get("name"));out.put("status",row.get("status"));out.put("version",row.get("version"));if(row.containsKey("sort_order"))out.put("sortOrder",row.get("sort_order"));return out;
    }
    @Transactional public Object saveTaxonomy(String type,String key,TaxonomyWrite in,long admin) {
        String table=type.equals("categories")?"scenic_category":"resource_tag";boolean category=type.equals("categories");long number;
        if(key==null){
            if(in.version()!=null)throw Problem.invalid("新建不接受version");
            number=category?insert("INSERT INTO scenic_category(name,sort_order,status,created_at,updated_at) VALUES (?,?,?,?,?)",Arrays.asList(in.name().strip(),in.sortOrder()==null?0:in.sortOrder(),in.status(),Api.now(),Api.now())):insert("INSERT INTO resource_tag(name,status,created_at,updated_at) VALUES (?,?,?,?)",Arrays.asList(in.name().strip(),in.status(),Api.now(),Api.now()));
        }else{
            number=id(key);var rows=db.queryForList("SELECT * FROM "+table+" WHERE id=? FOR UPDATE",number);if(rows.isEmpty())throw Problem.missing();checkVersion(rows.get(0),in.version());
            if(category)db.update("UPDATE scenic_category SET name=?,sort_order=?,status=?,updated_at=?,version=version+1 WHERE id=?",in.name().strip(),in.sortOrder()==null?0:in.sortOrder(),in.status(),Api.now(),number);
            else db.update("UPDATE resource_tag SET name=?,status=?,updated_at=?,version=version+1 WHERE id=?",in.name().strip(),in.status(),Api.now(),number);
        }
        audit.write(admin,key==null?"TAXONOMY_CREATE":"TAXONOMY_UPDATE",type,Long.toString(number),null,Map.of("name",in.name(),"status",in.status()),null);
        return taxonomyView(db.queryForMap("SELECT * FROM "+table+" WHERE id=?",number));
    }
    private void checkVersion(Map<String,Object> row,Integer version) {
        int current=((Number)row.get("version")).intValue();if(version==null)throw Problem.invalid("更新必须提供version");
        if(current!=version)throw new Problem(409,"VERSION_CONFLICT","数据已变化，请刷新后重试",Map.of("currentVersion",current));
    }
    public long insert(String sql,List<Object> values) {
        KeyHolder key=new GeneratedKeyHolder();
        db.update(connection->{var ps=connection.prepareStatement(sql,new String[]{"id"});for(int i=0;i<values.size();i++)ps.setObject(i+1,values.get(i));return ps;},key);
        return Objects.requireNonNull(key.getKey()).longValue();
    }
}
