package cn.fujian.tourism.geo;

import cn.fujian.tourism.common.Problem;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.math.BigDecimal;
import java.math.RoundingMode;
import java.net.URI;
import java.net.URLEncoder;
import java.net.http.*;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.*;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;

/**
 * 地图标注、地点搜索与两点路线。密钥只从服务端私有配置读取。
 * 上游为腾讯位置服务WebService；本类负责坐标顺序、单位与折线解压，页面不再二次猜测。
 */
@Service
public class MapService {
    private static final Logger LOG=LoggerFactory.getLogger(MapService.class);
    /** 福建省常用查询范围，仅作为未传边界时的默认视野。 */
    private static final double FUJIAN_SOUTH=23.30,FUJIAN_NORTH=28.60,FUJIAN_WEST=115.60,FUJIAN_EAST=120.80;
    private static final int LIMIT=200;
    private static final int PLACE_LIMIT=12;
    private static final Set<String> FUJIAN_CITIES=Set.of("福州","厦门","泉州","漳州","莆田","三明","南平","龙岩","宁德");
    private final JdbcTemplate db;private final ObjectMapper json;private final HttpClient http;
    private final String key;private final String baseUrl;private final long timeoutMs;
    private final boolean fallbackEnabled;private final String fallbackBase;private final long fallbackTimeoutMs;
    private volatile long tencentCooldownUntil=0;
    public MapService(JdbcTemplate db,ObjectMapper json,@Value("${app.map-key:}") String key,
        @Value("${app.map-base-url:https://apis.map.qq.com}") String baseUrl,
        @Value("${app.map-timeout-ms:3000}") long timeoutMs,
        @Value("${app.route-fallback-enabled:true}") boolean fallbackEnabled,
        @Value("${app.route-fallback-base:https://routing.openstreetmap.de}") String fallbackBase,
        @Value("${app.route-fallback-timeout-ms:5000}") long fallbackTimeoutMs) {
        this.db=db;this.json=json;this.key=key==null?"":key.trim();this.baseUrl=baseUrl;
        this.timeoutMs=Math.max(500,Math.min(10000,timeoutMs));
        this.fallbackEnabled=fallbackEnabled;this.fallbackBase=fallbackBase;
        this.fallbackTimeoutMs=Math.max(800,Math.min(15000,fallbackTimeoutMs));
        this.http=HttpClient.newBuilder().connectTimeout(Duration.ofMillis(this.timeoutMs)).build();
    }

    public Map<String,Object> spots(Double south,Double north,Double west,Double east,String city) {
        boolean any=south!=null||north!=null||west!=null||east!=null;
        boolean all=south!=null&&north!=null&&west!=null&&east!=null;
        if(any && !all)throw Problem.invalid("地图边界需同时提供south、north、west、east");
        if(city!=null && city.length()>32)throw Problem.invalid("城市参数过长");
        double s=FUJIAN_SOUTH,n=FUJIAN_NORTH,w=FUJIAN_WEST,e=FUJIAN_EAST;
        if(all) {
            if(south<-90||south>90||north<-90||north>90||west<-180||west>180||east<-180||east>180)throw Problem.invalid("地图边界超出经纬度范围");
            if(south>=north)throw Problem.invalid("south必须小于north");
            if(west>=east)throw Problem.invalid("west必须小于east");
            s=south;n=north;w=west;e=east;
        }
        StringBuilder where=new StringBuilder(" WHERE status='PUBLISHED' AND latitude BETWEEN ? AND ? AND longitude BETWEEN ? AND ?");
        var args=new ArrayList<Object>();args.add(s);args.add(n);args.add(w);args.add(e);
        if(city!=null && !city.isBlank()){where.append(" AND city=?");args.add(city.trim());}
        args.add(LIMIT+1);
        var rows=db.queryForList("SELECT id,name,latitude,longitude,category_id FROM scenic_spot"+where+" ORDER BY id LIMIT ?",args.toArray());
        boolean truncated=rows.size()>LIMIT;
        var items=(truncated?rows.subList(0,LIMIT):rows).stream().map(row->{
            var out=new LinkedHashMap<String,Object>();
            out.put("id",row.get("id").toString());out.put("name",row.get("name"));
            out.put("latitude",row.get("latitude"));out.put("longitude",row.get("longitude"));
            out.put("categoryName",db.queryForObject("SELECT name FROM scenic_category WHERE id=?",String.class,row.get("category_id")));
            return (Object)out;
        }).toList();
        return Map.of("items",items,"truncated",truncated,"bounds",Map.of("south",s,"north",n,"west",w,"east",e));
    }

    public Map<String,Object> places(String keyword,String city) {
        String query=keyword==null?"":keyword.strip();
        String area=city==null?"":city.strip();
        if(query.isEmpty() || query.length()>48 || query.codePoints().anyMatch(Character::isISOControl))
            throw Problem.invalid("请输入1至48个字符的地点名称");
        if(!area.isEmpty() && !FUJIAN_CITIES.contains(area))throw Problem.invalid("请选择福建省内的城市");
        if(key.isBlank())throw new Problem(503,"UPSTREAM_UNAVAILABLE","地点搜索尚未配置");

        String region=area.isEmpty()?"福建省":area+"市";
        String url=baseUrl.replaceAll("/+$","")+"/ws/place/v1/suggestion/?keyword="+encode(query)
            +"&region="+encode(region)+"&region_fix=1&page_index=1&page_size=20&key="+encode(key);
        JsonNode results=callTencent(url,"地点搜索",null).path("data");
        if(!results.isArray())throw new Problem(503,"UPSTREAM_UNAVAILABLE","地点搜索返回内容无法解析");

        var items=new LinkedHashSet<Map<String,Object>>();
        for(JsonNode place:results) {
            JsonNode location=place.path("location");
            JsonNode lat=location.path("lat"),lng=location.path("lng");
            String name=place.path("title").asText("").strip();
            String adcode=place.path("adcode").asText("");
            int type=place.path("type").asInt(0);
            if(name.isEmpty() || type==3 || type==4 || !adcode.matches("35[0-9]{4}")
                || (!area.isEmpty() && !region.equals(place.path("city").asText()))
                || !lat.isNumber() || !lng.isNumber() || !inFujianBounds(lat.doubleValue(),lng.doubleValue()))continue;
            items.add(Map.of("name",name,"address",place.path("address").asText(""),
                "latitude",lat.doubleValue(),"longitude",lng.doubleValue()));
            if(items.size()==PLACE_LIMIT)break;
        }
        return Map.of("items",List.copyOf(items));
    }

    public Map<String,Object> route(BigDecimal fromLatitude,BigDecimal fromLongitude,String spotId,String mode) {
        return route(fromLatitude,fromLongitude,spotId,null,null,mode);
    }

    public Map<String,Object> route(BigDecimal fromLatitude,BigDecimal fromLongitude,String spotId,
        BigDecimal toLatitude,BigDecimal toLongitude,String mode) {
        if(mode==null || !Set.of("WALKING","DRIVING").contains(mode))throw Problem.invalid("路线模式仅支持WALKING或DRIVING");
        if(fromLatitude==null || fromLongitude==null)throw Problem.invalid("请先选择起点");
        double fromLat=fromLatitude.doubleValue(),fromLng=fromLongitude.doubleValue();
        if(fromLat<3.0||fromLat>54.0||fromLng<73.0||fromLng>136.0)throw Problem.invalid("起点坐标超出可规划范围");
        Long targetSpotId=null;
        Map<String,Object> target;
        if(spotId!=null) {
            if(toLatitude!=null || toLongitude!=null)throw Problem.invalid("目的地应使用景点编号或经纬度");
            targetSpotId=parseId(spotId);
            var spots=db.queryForList("SELECT id,name,latitude,longitude FROM scenic_spot WHERE id=? AND status='PUBLISHED'",targetSpotId);
            if(spots.isEmpty())throw Problem.missing();
            var spot=spots.get(0);
            target=Map.of("id",spot.get("id").toString(),"name",spot.get("name"),
                "latitude",spot.get("latitude"),"longitude",spot.get("longitude"));
        }else {
            if(toLatitude==null || toLongitude==null)throw Problem.invalid("请提供目的地景点或完整经纬度");
            if(!inFujianBounds(toLatitude.doubleValue(),toLongitude.doubleValue()))throw Problem.invalid("目的地坐标超出福建导览范围");
            target=Map.of("latitude",toLatitude,"longitude",toLongitude);
        }
        double toLat=((Number)target.get("latitude")).doubleValue(),toLng=((Number)target.get("longitude")).doubleValue();
        Map<String,Object> route=null;
        boolean cooled=System.currentTimeMillis()<tencentCooldownUntil;
        if(!key.isBlank() && !(fallbackEnabled && cooled)) {
            try{route=tencentRoute(mode,fromLat,fromLng,toLat,toLng,targetSpotId);tencentCooldownUntil=0;}
            catch(Problem upstream) {
                boolean quotaOrDown=Set.of("UPSTREAM_UNAVAILABLE","UPSTREAM_TIMEOUT").contains(upstream.code);
                if(!fallbackEnabled || !quotaOrDown)throw upstream;
                // 配额或超时后冷却十分钟，避免每次请求都先等一次腾讯超时。
                tencentCooldownUntil=System.currentTimeMillis()+600_000;
                LOG.warn("腾讯路线不可用，改用备用路线源 spotId={} code={}",targetSpotId,upstream.code);
            }
        }else if(!fallbackEnabled) {
            throw new Problem(503,"UPSTREAM_UNAVAILABLE","路线服务尚未配置，请联系管理员");
        }
        if(route==null)route=fallbackRoute(mode,fromLat,fromLng,toLat,toLng,targetSpotId);
        var out=new LinkedHashMap<String,Object>(route);
        out.put("target",target);
        return out;
    }

    private Map<String,Object> tencentRoute(String mode,double fromLat,double fromLng,double toLat,double toLng,Long spotId) {
        JsonNode root=callUpstream(mode,fromLat,fromLng,toLat,toLng,spotId);
        JsonNode routes=root.path("result").path("routes");
        if(!routes.isArray() || routes.isEmpty())throw new Problem(422,"NO_ROUTE","两地之间暂未找到可行路线，请更换起点或出行方式");
        JsonNode route=routes.get(0);
        long distanceMeters=Math.round(route.path("distance").asDouble(0));
        long durationSeconds=Math.round(route.path("duration").asDouble(0)*60);
        var points=decompress(route.path("polyline"));
        if(distanceMeters<=0 || points.isEmpty())throw new Problem(422,"NO_ROUTE","两地之间暂未找到可行路线，请更换起点或出行方式");
        var steps=new ArrayList<Map<String,Object>>();
        for(JsonNode step:route.path("steps")) {
            String instruction=step.path("instruction").asText("");if(instruction.isBlank())continue;
            steps.add(Map.of("instruction",instruction,"distanceMeters",Math.round(step.path("distance").asDouble(0))));
        }
        var out=new LinkedHashMap<String,Object>();
        out.put("provider","TENCENT");
        out.put("mode",mode);out.put("distanceMeters",distanceMeters);out.put("durationSeconds",durationSeconds);
        out.put("points",points);out.put("steps",steps);
        return out;
    }

    /** 备用路线源：OpenStreetMap OSRM，返回WGS84折线，此处转换为GCJ02后再给页面。 */
    private Map<String,Object> fallbackRoute(String mode,double fromLat,double fromLng,double toLat,double toLng,Long spotId) {
        String profile=mode.equals("WALKING")?"routed-foot":"routed-car";
        double[] fromWgs=gcjToWgs(fromLat,fromLng),toWgs=gcjToWgs(toLat,toLng);
        String url=fallbackBase.replaceAll("/+$","")+"/"+profile+"/route/v1/driving/"
            +fmt(fromWgs[1])+","+fmt(fromWgs[0])+";"+fmt(toWgs[1])+","+fmt(toWgs[0])+"?overview=full&geometries=geojson&steps=true";
        HttpRequest request;
        try{request=HttpRequest.newBuilder(URI.create(url)).timeout(Duration.ofMillis(fallbackTimeoutMs)).GET().build();}
        catch(IllegalArgumentException e){throw new Problem(503,"UPSTREAM_UNAVAILABLE","备用路线源配置不正确");}
        HttpResponse<String> response;
        try{response=http.send(request,HttpResponse.BodyHandlers.ofString(StandardCharsets.UTF_8));}
        catch(java.net.http.HttpTimeoutException e){LOG.warn("备用路线上游超时 spotId={} mode={}",spotId,mode);throw new Problem(504,"UPSTREAM_TIMEOUT","备用路线服务响应超时，请稍后重试");}
        catch(java.io.IOException | InterruptedException e){if(e instanceof InterruptedException)Thread.currentThread().interrupt();LOG.warn("备用路线上游不可用 spotId={} mode={}",spotId,mode);throw new Problem(503,"UPSTREAM_UNAVAILABLE","路线服务暂时不可用，请稍后重试");}
        if(response.statusCode()!=200){LOG.warn("备用路线上游HTTP异常 spotId={} status={}",spotId,response.statusCode());throw new Problem(503,"UPSTREAM_UNAVAILABLE","路线服务暂时不可用，请稍后重试");}
        JsonNode root;
        try{root=json.readTree(response.body());}catch(Exception e){throw new Problem(503,"UPSTREAM_UNAVAILABLE","备用路线服务返回内容无法解析");}
        if(!"Ok".equals(root.path("code").asText(""))){LOG.warn("备用路线上游拒绝 spotId={} code={}",spotId,root.path("code").asText(""));throw new Problem(503,"UPSTREAM_UNAVAILABLE","路线服务暂时不可用，请稍后重试");}
        JsonNode routes=root.path("routes");
        if(!routes.isArray() || routes.isEmpty())throw new Problem(422,"NO_ROUTE","两地之间暂未找到可行路线，请更换起点或出行方式");
        JsonNode route=routes.get(0);
        long distanceMeters=Math.round(route.path("distance").asDouble(0));
        long durationSeconds=Math.round(route.path("duration").asDouble(0));
        var points=new ArrayList<Map<String,Object>>();
        for(JsonNode coordinate:route.path("geometry").path("coordinates")) {
            if(!coordinate.isArray() || coordinate.size()<2)continue;
            double[] gcj=wgsToGcj(coordinate.get(1).asDouble(),coordinate.get(0).asDouble());
            points.add(Map.of("latitude",round(gcj[0]),"longitude",round(gcj[1])));
        }
        if(distanceMeters<=0 || points.isEmpty())throw new Problem(422,"NO_ROUTE","两地之间暂未找到可行路线，请更换起点或出行方式");
        var steps=new ArrayList<Map<String,Object>>();
        JsonNode legs=route.path("legs");
        if(legs.isArray() && !legs.isEmpty()) {
            for(JsonNode step:legs.get(0).path("steps")) {
                String name=step.path("name").asText("");double length=step.path("distance").asDouble(0);
                if(length<1)continue;
                String instruction=name.isBlank()?"继续前行":"沿"+name+"前行";
                steps.add(Map.of("instruction",instruction,"distanceMeters",Math.round(length)));
                if(steps.size()>=20)break;
            }
        }
        var out=new LinkedHashMap<String,Object>();
        out.put("provider","OSRM");
        out.put("mode",mode);out.put("distanceMeters",distanceMeters);out.put("durationSeconds",durationSeconds);
        out.put("points",points);out.put("steps",steps);
        return out;
    }

    /** GCJ02转WGS84：OSRM按WGS84计算，传入前必须逆变换，否则起点会偏移约500米。 */
    static double[] gcjToWgs(double lat,double lng) {
        if(outOfChina(lat,lng))return new double[]{lat,lng};
        double wLat=lat,wLng=lng;
        for(int i=0;i<2;i++) {
            double[] gcj=wgsToGcj(wLat,wLng);
            wLat-=gcj[0]-lat;wLng-=gcj[1]-lng;
        }
        return new double[]{wLat,wLng};
    }

    /** WGS84转GCJ02，供OSRM折线与页面坐标体系统一。 */
    static double[] wgsToGcj(double lat,double lng) {
        if(outOfChina(lat,lng))return new double[]{lat,lng};
        double dLat=transformLat(lng-105,lat-35),dLng=transformLng(lng-105,lat-35);
        double radLat=lat/180.0*Math.PI,magic=Math.sin(radLat);magic=1-0.00669342162296594323*magic*magic;
        double sqrtMagic=Math.sqrt(magic);
        dLat=(dLat*180.0)/((6378245.0*(1-0.00669342162296594323))/(magic*sqrtMagic)*Math.PI);
        dLng=(dLng*180.0)/(6378245.0/sqrtMagic*Math.cos(radLat)*Math.PI);
        return new double[]{lat+dLat,lng+dLng};
    }
    private static boolean outOfChina(double lat,double lng) { return lng<72.004 || lng>137.8347 || lat<0.8293 || lat>55.8271; }
    private static double transformLat(double x,double y) {
        double ret=-100+2*x+3*y+0.2*y*y+0.1*x*y+0.2*Math.sqrt(Math.abs(x));
        ret+=(20*Math.sin(6*x*Math.PI)+20*Math.sin(2*x*Math.PI))*2/3;
        ret+=(20*Math.sin(y*Math.PI)+40*Math.sin(y/3*Math.PI))*2/3;
        ret+=(160*Math.sin(y/12*Math.PI)+320*Math.sin(y*Math.PI/30))*2/3;
        return ret;
    }
    private static double transformLng(double x,double y) {
        double ret=300+x+2*y+0.1*x*x+0.1*x*y+0.1*Math.sqrt(Math.abs(x));
        ret+=(20*Math.sin(6*x*Math.PI)+20*Math.sin(2*x*Math.PI))*2/3;
        ret+=(20*Math.sin(x*Math.PI)+40*Math.sin(x/3*Math.PI))*2/3;
        ret+=(150*Math.sin(x/12*Math.PI)+300*Math.sin(x/30*Math.PI))*2/3;
        return ret;
    }

    private JsonNode callUpstream(String mode,double fromLat,double fromLng,double toLat,double toLng,Long spotId) {
        String path=mode.equals("WALKING")?"walking":"driving";
        String url=baseUrl.replaceAll("/+$","")+"/ws/direction/v1/"+path+"/?from="+fmt(fromLat)+","+fmt(fromLng)
            +"&to="+fmt(toLat)+","+fmt(toLng)+"&key="+encode(key);
        return callTencent(url,"路线服务",spotId);
    }

    private JsonNode callTencent(String url,String service,Long spotId) {
        HttpRequest request;
        try{request=HttpRequest.newBuilder(URI.create(url)).timeout(Duration.ofMillis(timeoutMs)).GET().build();}
        catch(IllegalArgumentException e){throw new Problem(500,"INTERNAL_ERROR",service+"配置不正确");}
        HttpResponse<String> response;
        try{response=http.send(request,HttpResponse.BodyHandlers.ofString(StandardCharsets.UTF_8));}
        catch(java.net.http.HttpTimeoutException e){LOG.warn("{}上游超时 spotId={}",service,spotId);throw new Problem(504,"UPSTREAM_TIMEOUT",service+"响应超时，请稍后重试");}
        catch(java.io.IOException | InterruptedException e){if(e instanceof InterruptedException)Thread.currentThread().interrupt();LOG.warn("{}上游不可用 spotId={} reason={}",service,spotId,e.getClass().getSimpleName());throw new Problem(503,"UPSTREAM_UNAVAILABLE",service+"暂时不可用，请稍后重试");}
        if(response.statusCode()!=200){LOG.warn("{}上游HTTP异常 spotId={} status={}",service,spotId,response.statusCode());throw new Problem(503,"UPSTREAM_UNAVAILABLE",service+"暂时不可用，请稍后重试");}
        JsonNode root;
        try{root=json.readTree(response.body());}catch(Exception e){throw new Problem(503,"UPSTREAM_UNAVAILABLE",service+"返回内容无法解析");}
        int status=root==null?-1:root.path("status").asInt(-1);
        if(status!=0) {
            LOG.warn("{}上游拒绝 spotId={} upstreamStatus={}",service,spotId,status);
            throw new Problem(503,"UPSTREAM_UNAVAILABLE",service+"暂时不可用，请稍后重试");
        }
        return root;
    }

    private static boolean inFujianBounds(double latitude,double longitude) {
        return latitude>=FUJIAN_SOUTH && latitude<=FUJIAN_NORTH && longitude>=FUJIAN_WEST && longitude<=FUJIAN_EAST;
    }

    private static String encode(String value) { return URLEncoder.encode(value,StandardCharsets.UTF_8); }
    private static String fmt(double value) { return BigDecimal.valueOf(value).setScale(6,RoundingMode.HALF_UP).toPlainString(); }

    /** 腾讯Direction v1：扁平数组首对为十进制度，后续每项为相对同轴上一点的微度差分。 */
    static List<Map<String,Object>> decompress(JsonNode polyline) {
        var points=new ArrayList<Map<String,Object>>();
        if(!polyline.isArray() || polyline.size()<2 || polyline.size()%2!=0)return points;
        double lat=0,lng=0;
        for(int i=0;i<polyline.size();i+=2) {
            if(!polyline.get(i).isNumber() || !polyline.get(i+1).isNumber())return List.of();
            double rawLat=polyline.get(i).asDouble(),rawLng=polyline.get(i+1).asDouble();
            if(i==0){lat=rawLat;lng=rawLng;}
            else {lat+=rawLat/1e6;lng+=rawLng/1e6;}
            if(!Double.isFinite(lat)||!Double.isFinite(lng)||lat<-90||lat>90||lng<-180||lng>180)return List.of();
            points.add(Map.of("latitude",round(lat),"longitude",round(lng)));
        }
        return points;
    }
    private static double round(double value) { return BigDecimal.valueOf(value).setScale(6,RoundingMode.HALF_UP).doubleValue(); }
    private static Long parseId(String value) {
        try{long id=Long.parseLong(value==null?"":value);if(id<=0)throw new NumberFormatException();return id;}
        catch(NumberFormatException e){throw Problem.invalid("景点编号不正确");}
    }
}
