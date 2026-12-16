package cn.fujian.tourism;

import cn.fujian.tourism.auth.*;
import cn.fujian.tourism.booking.*;
import cn.fujian.tourism.catalog.*;
import cn.fujian.tourism.common.*;
import cn.fujian.tourism.media.MediaService;
import com.fasterxml.jackson.databind.*;
import com.sun.net.httpserver.HttpServer;
import java.net.*;
import java.nio.charset.StandardCharsets;
import java.nio.file.*;
import java.time.*;
import java.util.*;
import java.util.regex.*;
import java.util.stream.Stream;
import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;
import org.junit.jupiter.api.*;
import org.junit.jupiter.api.condition.EnabledIfSystemProperty;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.MethodSource;
import org.springframework.beans.factory.annotation.*;
import org.springframework.boot.test.autoconfigure.web.servlet.*;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.http.*;
import org.springframework.http.server.PathContainer;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.mock.web.MockMultipartFile;
import org.springframework.test.context.*;
import org.springframework.test.context.bean.override.mockito.*;
import org.springframework.test.web.servlet.*;
import org.springframework.test.web.servlet.request.*;
import org.springframework.web.bind.annotation.RequestMethod;
import org.springframework.web.method.HandlerMethod;
import org.springframework.web.util.pattern.PathPattern;
import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.*;

/** T36：逐项读取接口设计，在全新隔离MySQL执行；报告不保存会话、code或媒体签名。 */
@SpringBootTest(properties={"app.order-expiry-enabled=false","app.media-cleanup-enabled=false","app.demo-payment-enabled=true"})
@AutoConfigureMockMvc(print=MockMvcPrint.NONE)
@EnabledIfSystemProperty(named="database.tests",matches="true")
@TestInstance(TestInstance.Lifecycle.PER_CLASS)
class M6ContractMatrixTest {
    @Autowired JdbcTemplate db; @Autowired AuthService auth; @Autowired MediaService media;
    @Autowired OrderService orders; @Autowired MockMvc mvc; @Autowired ObjectMapper json;
    @Value("${app.media-secret}") String mediaSecret;
    @Autowired @Qualifier("requestMappingHandlerMapping") org.springframework.web.servlet.mvc.method.annotation.RequestMappingHandlerMapping mappings;
    @MockitoBean WechatGateway wechat;
    @MockitoSpyBean BusinessClock clock;
    static HttpServer upstream;
    static final Path DESIGN=Path.of("../../开发文档/05_接口设计文档.md");
    static final int ENDPOINT_COUNT=115;
    final List<Map<String,Object>> rows=new ArrayList<>();
    static final String PASSWORD="MatrixOnly_12345678";
    String prefix,adminToken,userToken,otherToken,expiredToken,revokedToken,orderNo,otherOrder;
    long admin,user,other,category,tag,cover,privateImage,audioAsset,spot,hiddenSpot,article,activity,hotel,room,ticket,audio,draft,pending,published,comment,publishedComment;
    LocalDateTime now; LocalDate day;
    record Endpoint(String id,String method,String path){public String toString(){return id+" "+method+" "+path;}}
    record Plan(String method,String path,Object body,int status,String shape){}
    record RouteMatch(PathPattern pattern, HandlerMethod handler){}
    interface Work {void run()throws Exception;}
    Map<String,Object> row,activeEvidence;

    @DynamicPropertySource static void upstream(DynamicPropertyRegistry registry)throws Exception {
        upstream=HttpServer.create(new InetSocketAddress("127.0.0.1",0),0);
        upstream.createContext("/ws/place/v1/suggestion/",exchange->{
            byte[] body="{\"status\":0,\"data\":[{\"title\":\"隔离地点\",\"adcode\":350102,\"city\":\"福州市\",\"address\":\"示例地址\",\"location\":{\"lat\":26.07,\"lng\":119.29}}]}".getBytes(StandardCharsets.UTF_8);
            exchange.getResponseHeaders().add("Content-Type","application/json");exchange.sendResponseHeaders(200,body.length);exchange.getResponseBody().write(body);exchange.close();
        });
        upstream.createContext("/",exchange->{
            byte[] body="{\"status\":0,\"result\":{\"routes\":[{\"distance\":1200,\"duration\":18,\"polyline\":[26.07,119.29,1000,1000],\"steps\":[{\"instruction\":\"隔离上游路线\"}]}]}}".getBytes(StandardCharsets.UTF_8);
            exchange.getResponseHeaders().add("Content-Type","application/json");exchange.sendResponseHeaders(200,body.length);exchange.getResponseBody().write(body);exchange.close();
        });upstream.start();
        registry.add("app.map-key",()->"isolated-map-fixture");
        registry.add("app.map-base-url",()->"http://127.0.0.1:"+upstream.getAddress().getPort());
        registry.add("app.route-fallback-enabled",()->"false");
    }
    Stream<Endpoint> endpoints()throws Exception {
        var found=new ArrayList<Endpoint>();var pattern=Pattern.compile("^\\| ([UAC]\\d{2}) \\| (GET|POST|PUT|PATCH|DELETE) ([^ |]+) \\|.*$");
        for(String line:Files.readAllLines(DESIGN)){var match=pattern.matcher(line);if(match.matches())found.add(new Endpoint(match.group(1),match.group(2),"/api/v1"+match.group(3)));}
        assertEquals(ENDPOINT_COUNT,found.size());assertEquals(ENDPOINT_COUNT,found.stream().map(Endpoint::id).distinct().count());return found.stream();
    }
    @BeforeAll void isolate(){
        String schema=db.queryForObject("SELECT DATABASE()",String.class);int port=db.queryForObject("SELECT @@port",Integer.class);
        assertTrue(schema.startsWith("m6_contract_") && port!=3306 && port!=3307,"只允许全新M6隔离实例，拒绝主项目/系统库");
    }
    long add(String table,String column,String value){return db.queryForObject("SELECT id FROM "+table+" WHERE "+column+"=?",Long.class,value);}
    long uploaded(String purpose,String type,long owner,byte[] bytes)throws Exception {
        return Long.parseLong(media.upload(new MockMultipartFile("file",purpose.equals("AUDIO")?"matrix.mp3":"matrix.png",purpose.equals("AUDIO")?"audio/mpeg":"image/png",bytes),purpose,type,owner).get("id").toString());
    }
    @BeforeEach void fixture()throws Exception {
        prefix="m6_"+UUID.randomUUID().toString().substring(0,8);now=Api.now().withNano(0);day=now.toLocalDate().plusDays(2);doReturn(now).when(clock).now();
        when(wechat.exchange(anyString())).thenAnswer(call->prefix+"_upstream_"+call.getArgument(0));
        db.update("INSERT INTO admin_user(username,password_hash,display_name,created_at,updated_at) VALUES (?,?,'隔离矩阵管理员',NOW(),NOW())",prefix,auth.hashPassword(PASSWORD));admin=add("admin_user","username",prefix);adminToken=auth.login(prefix,PASSWORD).get("token").toString();
        for(String suffix:List.of("_a","_b"))db.update("INSERT INTO app_user(openid,nickname,created_at,updated_at) VALUES (?,?,NOW(),NOW())",prefix+suffix,prefix+suffix);
        user=add("app_user","openid",prefix+"_a");other=add("app_user","openid",prefix+"_b");
        userToken=session(user);otherToken=session(other);expiredToken=session(user);revokedToken=session(user);
        db.update("UPDATE auth_session SET expires_at=DATE_SUB(NOW(),INTERVAL 1 DAY) WHERE token_hash=?",AuthService.sha(expiredToken.getBytes(StandardCharsets.UTF_8)));
        db.update("UPDATE auth_session SET revoked_at=NOW() WHERE token_hash=?",AuthService.sha(revokedToken.getBytes(StandardCharsets.UTF_8)));
        db.update("INSERT INTO scenic_category(name,created_at,updated_at) VALUES (?,NOW(),NOW())",prefix);category=add("scenic_category","name",prefix);
        db.update("INSERT INTO resource_tag(name,created_at,updated_at) VALUES (?,NOW(),NOW())",prefix);tag=add("resource_tag","name",prefix);
        byte[] png=Files.readAllBytes(Path.of("../tests/fixtures/media/valid.png"));
        cover=uploaded("RESOURCE_IMAGE","ADMIN",admin,png);privateImage=uploaded("NOTE_IMAGE","USER",user,png);audioAsset=uploaded("AUDIO","ADMIN",admin,M4MediaMapTest.mp3(100,9,417));
        for(String state:List.of("PUBLISHED","HIDDEN"))db.update("INSERT INTO scenic_spot(category_id,name,city,address,latitude,longitude,summary,description,open_hours,cover_asset_id,gallery_asset_ids,status,created_at,updated_at) VALUES (?,?,'福州','仅隔离矩阵地点',26.07,119.29,'隔离摘要','隔离正文','以公告为准',?,'[]',?,NOW(),NOW())",category,prefix+state,cover,state);
        spot=add("scenic_spot","name",prefix+"PUBLISHED");hiddenSpot=add("scenic_spot","name",prefix+"HIDDEN");
        db.update("INSERT INTO scenic_tag(scenic_id,tag_id,created_at,updated_at) VALUES (?,?,NOW(),NOW())",spot,tag);
        db.update("INSERT INTO scenic_audio(scenic_id,asset_id,title,transcript,duration_seconds,sort_order,created_at,updated_at) VALUES (?,?,'隔离音频','隔离稿',3,0,NOW(),NOW())",spot,audioAsset);audio=db.queryForObject("SELECT id FROM scenic_audio WHERE scenic_id=?",Long.class,spot);
        db.update("INSERT INTO article(title,category,summary,cover_asset_id,content,body_asset_ids,author_admin_id,status,published_at,created_at,updated_at) VALUES (?,'NEWS','隔离摘要',?,'<p>隔离内容</p>','[]',?,'PUBLISHED',NOW(),NOW(),NOW())",prefix,cover,admin);article=add("article","title",prefix);
        db.update("INSERT INTO activity(title,city,location,start_at,end_at,cover_asset_id,content,body_asset_ids,status,created_at,updated_at) VALUES (?,'福州','隔离地点',?,?,?,'<p>隔离活动</p>','[]','PUBLISHED',NOW(),NOW())",prefix,now.minusDays(1),now.plusDays(2),cover);activity=add("activity","title",prefix);
        db.update("INSERT INTO hotel(name,city,scenic_id,address,latitude,longitude,description,cover_asset_id,gallery_asset_ids,status,created_at,updated_at) VALUES (?,'福州',?,'隔离地址',26.07,119.29,'隔离酒店',?,'[]','PUBLISHED',NOW(),NOW())",prefix,spot,cover);hotel=add("hotel","name",prefix);
        db.update("INSERT INTO room_type(hotel_id,name,bed_description,max_guests,facilities,status,created_at,updated_at) VALUES (?,'隔离房型','双床',2,'独立卫浴','ENABLED',NOW(),NOW())",hotel);room=db.queryForObject("SELECT id FROM room_type WHERE hotel_id=?",Long.class,hotel);
        db.update("INSERT INTO room_inventory(room_type_id,stay_date,price_cents,total_count,created_at,updated_at) VALUES (?,?,2400,100,NOW(),NOW())",room,day);
        db.update("INSERT INTO ticket_product(scenic_id,name,booking_notice,status,created_at,updated_at) VALUES (?,'隔离票','仅模拟预订','ENABLED',NOW(),NOW())",spot);ticket=db.queryForObject("SELECT id FROM ticket_product WHERE scenic_id=?",Long.class,spot);
        db.update("INSERT INTO ticket_inventory(ticket_product_id,use_date,price_cents,total_count,created_at,updated_at) VALUES (?,?,1200,100,NOW(),NOW())",ticket,day);
        for(String status:List.of("DRAFT","PENDING","PUBLISHED"))db.update("INSERT INTO travel_note(user_id,scenic_id,title,content,status,submitted_at,published_at,created_at,updated_at) VALUES (?,?,?,? ,?,NOW(),NOW(),NOW(),NOW())",user,spot,prefix+status,"这是仅存在于隔离数据库的游记正文，满足提交长度要求。",status);
        draft=add("travel_note","title",prefix+"DRAFT");pending=add("travel_note","title",prefix+"PENDING");published=add("travel_note","title",prefix+"PUBLISHED");
        db.update("INSERT INTO travel_note(user_id,title,content,created_at,updated_at) VALUES (? ,?,'另一用户私有草稿',NOW(),NOW())",other,prefix+"other");
        for(String status:List.of("PENDING","PUBLISHED"))db.update("INSERT INTO note_comment(note_id,user_id,content,status,created_at,updated_at) VALUES (?,?,?,?,NOW(),NOW())",published,user,prefix+status,status);
        comment=add("note_comment","content",prefix+"PENDING");publishedComment=add("note_comment","content",prefix+"PUBLISHED");
        db.update("INSERT INTO note_comment(note_id,user_id,content,status,created_at,updated_at) VALUES (?,?,?,'PENDING',NOW(),NOW())",published,other,prefix+"other-comment");
        db.update("INSERT INTO scenic_favorite(user_id,scenic_id,created_at,updated_at) VALUES (?,?,NOW(),NOW()),(?,?,NOW(),NOW())",user,spot,other,hiddenSpot);
        orderNo=makeOrder(user,userToken);otherOrder=makeOrder(other,otherToken);
    }
    String session(long id){return auth.userSession(id,Map.of("id",Long.toString(id))).get("token").toString();}
    Map<String,Object> subject(long id,String token){var identity=db.queryForMap("SELECT * FROM app_user WHERE id=?",id);identity.put("session_id",db.queryForObject("SELECT id FROM auth_session WHERE token_hash=?",Long.class,AuthService.sha(token.getBytes(StandardCharsets.UTF_8))));return identity;}
    String makeOrder(long id,String token){return orders.create(new OrderService.OrderCreate(UUID.randomUUID().toString(),"TICKET",s(ticket),day,null,null,null,1,"隔离联系人","13800001234",1200L),subject(id,token)).orderNo();}
    Plan hotelAction(Endpoint endpoint){
        String number=orders.create(new OrderService.OrderCreate(UUID.randomUUID().toString(),"HOTEL",null,null,s(room),day,day.plusDays(1),1,"隔离联系人","13800001234",2400L),subject(user,userToken)).orderNo();
        orders.act(number,user,null,"DEMO_PAY",null);
        String action=switch(endpoint.id()){
            case "A63"->{doReturn(day.atTime(15,0)).when(clock).now();yield "check-in";}
            case "A64","A66"->{
                orders.act(number,user,null,"CANCEL","隔离取消");
                orders.requestRefund(number,user,"隔离退款申请",0);
                yield endpoint.id().equals("A64")?"refund":"reject-refund";
            }
            case "A65"->{doReturn(day.plusDays(1).atTime(12,0)).when(clock).now();yield "no-show";}
            default->throw new IllegalArgumentException(endpoint.id());
        };
        var body=m("reason","隔离酒店处理");
        if(Set.of("A64","A66").contains(endpoint.id()))body.put("attempt",1);
        return plan(endpoint.method(),"/admin/orders/"+number+"/"+action,body,200,"order");
    }
    Plan hotelRefundRequest(Endpoint endpoint){
        String number=orders.create(new OrderService.OrderCreate(UUID.randomUUID().toString(),"HOTEL",null,null,s(room),day,day.plusDays(1),1,"隔离联系人","13800001234",2400L),subject(user,userToken)).orderNo();
        orders.act(number,user,null,"DEMO_PAY",null);
        orders.act(number,user,null,"CANCEL","隔离取消");
        return plan(endpoint.method(),"/me/orders/"+number+"/request-refund",m("reason","隔离申请","attempt",0),200,"order");
    }
    Plan guestCheckIn(Endpoint endpoint){
        String number=orders.create(new OrderService.OrderCreate(UUID.randomUUID().toString(),"HOTEL",null,null,s(room),day,day.plusDays(1),1,"隔离联系人","13800001234",2400L),subject(user,userToken)).orderNo();
        orders.act(number,user,null,"DEMO_PAY",null);
        doReturn(day.atTime(15,0)).when(clock).now();
        return plan(endpoint.method(),"/me/orders/"+number+"/check-in",null,200,"order");
    }
    String s(long id){return Long.toString(id);}
    Map<String,Object> m(Object... pairs){var out=new LinkedHashMap<String,Object>();for(int i=0;i<pairs.length;i+=2)out.put(pairs[i].toString(),pairs[i+1]);return out;}
    Plan plan(String method,String path,Object body,int status,String shape){if(status==201 && body instanceof Map<?,?> values){var copy=m();values.forEach((k,v)->copy.put(k.toString(),v));copy.remove("version");body=copy;}return new Plan(method,"/api/v1"+path,body,status,shape);}
    Map<String,Object> version(Object... pairs){var out=m(pairs);out.put("version",1);return out;}
    Map<String,Object> spotBody(){return version("categoryId",s(category),"name",prefix+"write","city","福州","address","隔离地址","latitude",26.07,"longitude",119.29,"summary","隔离摘要","description","隔离正文","openHours","以公告为准","coverAssetId",s(cover),"galleryAssetIds",List.of(),"tagIds",List.of(s(tag)));}
    Map<String,Object> hotelBody(){return version("name",prefix+"write","city","福州","address","隔离地址","latitude",26.07,"longitude",119.29,"description","隔离正文","coverAssetId",s(cover),"galleryAssetIds",List.of());}
    Map<String,Object> roomBody(){return version("hotelId",s(hotel),"name",prefix+"write","bedDescription","双床","maxGuests",2,"facilities","独立卫浴","status","ENABLED");}
    Map<String,Object> articleBody(){return version("title",prefix+"write","category","NEWS","summary","隔离摘要","coverAssetId",s(cover),"content","<p>隔离正文</p>");}
    Map<String,Object> activityBody(){return version("title",prefix+"write","city","福州","location","隔离地点","startAt",now.atOffset(ZoneOffset.ofHours(8)).toString(),"endAt",now.plusDays(1).atOffset(ZoneOffset.ofHours(8)).toString(),"coverAssetId",s(cover),"content","<p>隔离正文</p>");}
    Map<String,Object> noteBody(){return version("title",prefix+"write","content","这是隔离数据库中的契约测试正文，长度超过二十个汉字。","imageAssetIds",List.of());}
    Map<String,Object> calendar(){return m("days",List.of(m("date",day.plusDays(1).toString(),"priceCents",1600,"totalCount",80,"saleStatus","OPEN")));}
    String dates(){return "?startDate="+day+"&endDate="+day;}
    String statsDates(){return "?startDate="+now.toLocalDate()+"&endDate="+now.toLocalDate();}
    Plan normal(Endpoint e){String id=e.id();String method=e.method();return switch(id){
        case "U01"->plan(method,"/auth/wechat",m("code","matrix-code"),200,"session");
        case "U02"->plan(method,"/me",null,200,"profile");case "U03"->plan(method,"/me",m("nickname",prefix+"updated"),200,"profile");
        case "U04"->plan(method,"/auth/logout",null,200,"ack");case "U05"->plan(method,"/categories",null,200,"array");
        case "U06","U08","U10","U15","U25"->plan(method,e.path().substring(7),null,200,"page");
        case "U07"->plan(method,"/spots/"+spot,null,200,"id");case "U09"->plan(method,"/articles/"+article,null,200,"id");case "U11"->plan(method,"/activities/"+activity,null,200,"id");
        case "U12"->plan(method,"/map/spots",null,200,"map");case "U13"->plan(method,"/routes?fromLatitude=26.06&fromLongitude=119.28&toSpotId="+spot+"&mode=WALKING",null,200,"route");
        case "U14"->plan(method,"/spots/"+spot+"/audios",null,200,"array");case "U16"->plan(method,"/hotels/"+hotel,null,200,"id");case "U17"->plan(method,"/spots/"+spot+"/tickets",null,200,"array");
        case "U18"->plan(method,"/tickets/"+ticket+"/calendar"+dates(),null,200,"array");case "U19"->plan(method,"/room-types/"+room+"/availability?checkIn="+day+"&checkOut="+day.plusDays(1)+"&quantity=1",null,200,"availability");
        case "U20"->plan(method,"/orders",m("clientRequestId",UUID.randomUUID().toString(),"orderType","TICKET","ticketProductId",s(ticket),"useDate",day.toString(),"quantity",1,"contactName","隔离联系人","contactPhone","13800001234","expectedAmountCents",1200),201,"order");
        case "U21"->plan(method,"/me/orders",null,200,"page");case "U22"->plan(method,"/me/orders/"+orderNo,null,200,"order");case "U23"->plan(method,"/me/orders/"+orderNo+"/demo-pay",null,200,"order");case "U24"->plan(method,"/me/orders/"+orderNo+"/cancel",m("reason","隔离取消"),200,"order");
        case "U26"->plan(method,"/notes/"+published,null,200,"id");case "U27"->plan(method,"/me/notes",null,200,"page");case "U28"->plan(method,"/me/notes",noteBody(),201,"id");
        case "U29"->plan(method,"/me/notes/"+draft,null,200,"id");case "U30"->plan(method,"/me/notes/"+draft,noteBody(),200,"id");case "U31"->plan(method,"/me/notes/"+draft+"/submit",m("version",1),200,"id");case "U32"->plan(method,"/me/notes/"+draft+"?version=1",null,200,"ack");
        case "U33"->plan(method,"/notes/"+published+"/like",m("liked",true),200,"like");case "U34"->plan(method,"/notes/"+published+"/comments",null,200,"page");case "U35"->plan(method,"/notes/"+published+"/comments",m("content","隔离评论"),201,"id");case "U36"->plan(method,"/me/comments",null,200,"page");case "U37"->plan(method,"/me/comments/"+comment+"?version=1",null,200,"ack");
        case "U38"->plan(method,"/me/favorites/"+spot,m("favorite",true),200,"favorite");case "U39"->plan(method,"/me/favorites",null,200,"page");case "U40"->plan(method,"/recommendations",null,200,"array");case "U41"->plan(method,"/behaviors",m("eventId",UUID.randomUUID().toString(),"eventType","VIEW","targetType","SPOT","targetId",s(spot),"visitorKey",UUID.randomUUID().toString()),200,"behavior");
        case "U42"->plan(method,"/hotels/next-stay?checkIn="+day.minusDays(1)+"&checkOut="+day+"&quantity=1&scenicId="+spot,null,200,"nextStay");
        case "U43"->plan(method,"/map/places?keyword="+prefix+"&city=福州",null,200,"places");
        case "U44"->hotelRefundRequest(e);
        case "U45"->guestCheckIn(e);
        case "U46"->plan(method,"/me/messages",null,200,"page");
        case "A63","A64","A65","A66"->hotelAction(e);
        case "C01"->plan(method,"/assets",null,201,"id");case "C02"->plan(method,"/assets/"+privateImage+"/access",null,200,"access");case "C03"->plan(method,media.link(privateImage,"PRIVATE_USER",user,0).substring(7),null,200,"media");
        case "A01"->plan(method,"/admin/auth/login",m("username",prefix,"password",PASSWORD),200,"session");case "A02"->plan(method,"/admin/me",null,200,"profile");case "A03"->plan(method,"/admin/auth/logout",null,200,"ack");case "A04"->plan(method,"/admin/me/password",m("oldPassword",PASSWORD,"newPassword","MatrixChanged_1234"),200,"ack");
        case "A05","A08","A11","A19","A24","A29","A34","A38","A41","A46","A51","A55","A62"->plan(method,e.path().substring(7),null,200,"page");
        case "A06","A09"->plan(method,id.equals("A06")?"/admin/categories":"/admin/tags",m("name",prefix+"write","sortOrder",1,"status","ENABLED"),201,"id");
        case "A07"->plan(method,"/admin/categories/"+category,version("name",prefix+"updated","sortOrder",2,"status","ENABLED"),200,"id");case "A10"->plan(method,"/admin/tags/"+tag,version("name",prefix+"updated","status","ENABLED"),200,"id");
        case "A12"->plan(method,"/admin/spots/"+spot,null,200,"id");case "A13"->plan(method,"/admin/spots",spotBody(),201,"id");case "A14"->plan(method,"/admin/spots/"+spot,spotBody(),200,"id");case "A15"->plan(method,"/admin/spots/"+spot+"/status",version("status","HIDDEN","reason","隔离下架"),200,"id");
        case "A16"->plan(method,"/admin/spots/"+spot+"/audios",null,200,"page");case "A17"->plan(method,"/admin/spots/"+spot+"/audios",m("assetId",s(audioAsset),"title",prefix+"write","transcript","隔离稿","sortOrder",1,"status","ENABLED"),201,"id");case "A18"->plan(method,"/admin/audios/"+audio,version("assetId",s(audioAsset),"title",prefix+"updated","transcript","隔离稿","sortOrder",2,"status","ENABLED"),200,"id");
        case "A20","A21"->plan(method,"/admin/tickets"+(id.equals("A21")?"/"+ticket:""),version("scenicId",s(spot),"name",prefix+"write","bookingNotice","仅模拟","status","ENABLED"),id.equals("A20")?201:200,"id");case "A22"->plan(method,"/admin/tickets/"+ticket+"/calendar"+dates(),null,200,"array");case "A23"->plan(method,"/admin/tickets/"+ticket+"/calendar",calendar(),200,"array");
        case "A25"->plan(method,"/admin/hotels/"+hotel,null,200,"id");case "A26","A27"->plan(method,"/admin/hotels"+(id.equals("A27")?"/"+hotel:""),hotelBody(),id.equals("A26")?201:200,"id");case "A28"->plan(method,"/admin/hotels/"+hotel+"/status",version("status","HIDDEN"),200,"id");
        case "A30","A31"->plan(method,"/admin/room-types"+(id.equals("A31")?"/"+room:""),roomBody(),id.equals("A30")?201:200,"id");case "A32"->plan(method,"/admin/room-types/"+room+"/calendar"+dates(),null,200,"array");case "A33"->plan(method,"/admin/room-types/"+room+"/calendar",calendar(),200,"array");
        case "A35"->plan(method,"/admin/orders/"+orderNo,null,200,"order");case "A36"->plan(method,"/admin/orders/"+orderNo+"/cancel",m("reason","隔离取消"),200,"order");case "A37"->plan(method,"/admin/orders/"+orderNo+"/complete",m("reason","隔离履约"),200,"order");
        case "A39"->plan(method,"/admin/users/"+user,null,200,"id");case "A40"->plan(method,"/admin/users/"+other+"/status",version("status","DISABLED","reason","隔离停用"),200,"id");
        case "A42"->plan(method,"/admin/articles/"+article,null,200,"id");case "A43","A44"->plan(method,"/admin/articles"+(id.equals("A44")?"/"+article:""),articleBody(),id.equals("A43")?201:200,"id");case "A45"->plan(method,"/admin/articles/"+article+"/status",version("status","HIDDEN","reason","隔离下架"),200,"id");
        case "A47"->plan(method,"/admin/activities/"+activity,null,200,"id");case "A48","A49"->plan(method,"/admin/activities"+(id.equals("A49")?"/"+activity:""),activityBody(),id.equals("A48")?201:200,"id");case "A50"->plan(method,"/admin/activities/"+activity+"/status",version("status","HIDDEN","reason","隔离下架"),200,"id");
        case "A52"->plan(method,"/admin/notes/"+pending,null,200,"id");case "A53"->plan(method,"/admin/notes/"+pending+"/review",version("decision","APPROVE"),200,"id");case "A54"->plan(method,"/admin/notes/"+published+"/hide",version("reason","隔离下架"),200,"id");
        case "A56"->plan(method,"/admin/comments/"+comment+"/review",version("decision","APPROVE"),200,"id");case "A57"->plan(method,"/admin/comments/"+publishedComment+"/hide",version("reason","隔离下架"),200,"id");
        case "A58","A59","A60"->plan(method,e.path().substring(7)+statsDates(),null,200,id.equals("A58")?"stats":"array");case "A61"->plan(method,"/admin/stats/hot-spots",null,200,"array");
        default->throw new IllegalArgumentException("尚未配置接口 "+id);
    };}
    void record(String axis,String scenario,Work action){var item=m("axis",axis,"scenario",scenario,"requests",new ArrayList<Map<String,Object>>());activeEvidence=item;try{action.run();item.put("result","PASS");}catch(Exception|AssertionError error){item.put("result","FAIL");item.put("failure",error.getClass().getSimpleName());}finally{activeEvidence=null;}@SuppressWarnings("unchecked") var checks=(List<Map<String,Object>>)row.get("checks");checks.add(item);}
    void na(String axis,String reason){@SuppressWarnings("unchecked") var checks=(List<Map<String,Object>>)row.get("checks");checks.add(m("axis",axis,"result","N/A","reason",reason));}
    JsonNode request(Plan p,String token,int expected,String code)throws Exception {
        MockHttpServletRequestBuilder builder;
        if(p.path().equals("/api/v1/assets")){var upload=multipart(p.path());if(!"MISSING_FILE".equals(p.body()))upload.file(new MockMultipartFile("file","matrix.png","image/png",Files.readAllBytes(Path.of("../tests/fixtures/media/valid.png"))));builder=upload.param("purpose",p.body()==null||"MISSING_FILE".equals(p.body())?"NOTE_IMAGE":p.body().toString());}
        else {builder=MockMvcRequestBuilders.request(HttpMethod.valueOf(p.method()),p.path());if(p.body()!=null)builder.contentType(MediaType.APPLICATION_JSON).content(json.writeValueAsBytes(p.body()));}
        if(token!=null)builder.header("Authorization","Bearer "+token);
        if(p.shape().equals("range"))builder.header("Range","bytes=0-99");
        var response=mvc.perform(builder).andReturn().getResponse();
        if(activeEvidence!=null){@SuppressWarnings("unchecked") var requests=(List<Map<String,Object>>)activeEvidence.get("requests");requests.add(m("method",p.method(),"samplePath",p.path().split("\\?")[0],"expectedHttp",expected,"actualHttp",response.getStatus(),"expectedCode",Set.of("media","range").contains(p.shape())&&expected<400?"MEDIA_STREAM":code));}
        assertEquals(expected,response.getStatus(),"HTTP预期 "+expected+" 实际 "+response.getStatus());
        if(p.shape().equals("media") && expected==200){assertEquals("image/png",response.getContentType());assertTrue(response.getContentAsByteArray().length>20);return json.nullNode();}
        if(p.shape().equals("range") && expected==206){assertEquals("audio/mpeg",response.getContentType());assertEquals(100,response.getContentAsByteArray().length);assertTrue(response.getHeader("Content-Range").startsWith("bytes 0-99/"));return json.nullNode();}
        var tree=json.readTree(response.getContentAsByteArray());assertEquals(code,tree.path("code").asText());assertTrue(tree.path("requestId").asText().matches("[0-9a-f-]{36}"));assertTrue(tree.path("serverTime").asText().endsWith("+08:00"));
        if(expected>=400){assertTrue(tree.path("data").isNull());assertFalse(tree.toString().contains("java.lang."));if(expected==400)assertTrue(tree.path("errorDetails").path("fieldErrors").isArray());}
        else assertTrue(tree.path("errorDetails").isNull());return tree.path("data");
    }
    Plan invalid(Endpoint e,Plan p){String id=e.id();String base=p.path().split("\\?")[0];
        if(Set.of("U02","U04","U05","A02","A03").contains(id))return null;
        if(id.equals("C01"))return new Plan(p.method(),p.path(),"MISSING_FILE",400,p.shape());
        if(id.equals("C03"))return new Plan("GET",base,null,400,"id");
        if(p.method().equals("DELETE"))return new Plan(p.method(),base+"?version=no",null,400,p.shape());
        if(!p.method().equals("GET") && !Set.of("U23","U45").contains(id))return new Plan(p.method(),base,m("unknownField",true),400,p.shape());
        if(Set.of("U18","A22","A32","U19","U13","U42","U43","A58","A59","A60").contains(id))return new Plan(p.method(),base,null,400,p.shape());
        if(id.equals("U12"))return new Plan("GET",base+"?south=26",null,400,p.shape());
        if(id.equals("U40"))return new Plan("GET",base+"?limit=21",null,400,p.shape());
        if(id.equals("A61"))return new Plan("GET",base+"?days=91",null,400,p.shape());
        if(e.path().contains("{"))return new Plan(p.method(),base.replaceFirst("/(?:[0-9]+|[TH][0-9a-f]{32})(?=/|$)","/!"),p.body(),400,p.shape());
        return new Plan("GET",base+"?page=0",null,400,p.shape());
    }
    String role(Endpoint e){if(e.id().equals("A01")||e.id().equals("U01"))return "LOGIN";if(e.id().startsWith("A"))return "ADMIN";if(e.id().equals("C02"))return "FILE_ACCESS";if(e.id().equals("C03"))return "SIGNED";if(e.id().equals("C01"))return "BOTH";return Set.of("U02","U03","U04","U20","U21","U22","U23","U24","U27","U28","U29","U30","U31","U32","U33","U35","U36","U37","U38","U39","U44","U45","U46").contains(e.id())?"USER":"PUBLIC";}
    void assertShape(Endpoint e,Plan p,JsonNode data){switch(p.shape()){
        case "page"->{assertTrue(data.path("items").isArray());assertTrue(data.path("total").isIntegralNumber());assertTrue(data.path("page").isInt());assertTrue(data.path("size").isInt());for(var item:data.path("items"))if(item.has("id"))assertTrue(item.path("id").isTextual());}
        case "array"->assertTrue(data.isArray());case "id","profile"->{assertTrue(data.path("id").isTextual());assertFalse(data.has("passwordHash"));assertFalse(data.has("openid"));}
        case "session"->{assertTrue(data.path("token").isTextual());assertTrue(data.path("profile").path("id").isTextual());assertTrue(data.path("expiresAt").isTextual());}
        case "ack"->assertTrue(data.path("acknowledged").asBoolean());case "order"->{assertTrue(data.path("orderNo").isTextual());assertEquals("DEMO",data.path("paymentMode").asText());assertTrue(data.path("amountCents").isIntegralNumber());assertTrue(data.path("inventoryLines").isArray());}
        case "map"->{assertTrue(data.path("items").isArray());assertTrue(data.path("truncated").isBoolean());}
        case "places"->{assertEquals("隔离地点",data.path("items").get(0).path("name").asText());assertEquals(26.07,data.path("items").get(0).path("latitude").asDouble());}
        case "route"->{assertEquals(1200,data.path("distanceMeters").asInt());assertEquals(1080,data.path("durationSeconds").asInt());assertTrue(data.path("points").isArray());}
        case "availability"->{assertTrue(data.path("bookable").asBoolean());assertEquals(2400,data.path("amountCents").asInt());}
        case "nextStay"->{
            assertEquals("SUGGESTED",data.path("status").asText());
            var suggestion=data.path("suggestion");
            assertEquals(day.toString(),suggestion.path("checkIn").asText());
            assertEquals(day.plusDays(1).toString(),suggestion.path("checkOut").asText());
            assertEquals(1,suggestion.path("quantity").intValue());
            assertEquals(1,suggestion.path("nightCount").intValue());
            assertEquals(2400L,suggestion.path("amountCents").longValue());
        }
        case "access"->{assertEquals(s(privateImage),data.path("assetId").asText());assertTrue(data.path("url").asText().contains("signature="));}
        case "like"->{assertTrue(data.path("liked").asBoolean());assertTrue(data.path("likeCount").asInt()>0);}
        case "favorite"->assertTrue(data.path("favorite").asBoolean());case "behavior"->assertTrue(data.path("recorded").asBoolean());
        case "stats"->{assertEquals("DEMO",data.path("paymentMode").asText());assertTrue(data.path("confirmedAmountCents").isIntegralNumber());}case "media"->{}default->fail("缺少DTO断言");
    }
        String id=e.id();if(id.equals("U02")||id.equals("U03"))assertEquals(s(user),data.path("id").asText());
        if(Set.of("U21","U27","U36","U39","U46").contains(id)){String serialized=data.toString();assertFalse(serialized.contains(otherOrder));assertFalse(serialized.contains(prefix+"other"));if(id.equals("U39"))assertFalse(serialized.contains("\"id\":\""+hiddenSpot+"\""));}
        if(Set.of("A63","U45").contains(id)){assertEquals("CHECKED_IN",data.path("status").asText());assertTrue(data.path("checkedInAt").isTextual());}
        if(id.equals("U44")){assertEquals("CANCELLED",data.path("status").asText());assertEquals("PENDING",data.path("refundStatus").asText());assertTrue(data.path("refundRequestedAt").isTextual());}
        if(id.equals("A64")){assertEquals("CANCELLED",data.path("status").asText());assertEquals("REFUNDED",data.path("refundStatus").asText());assertEquals(2400,data.path("refundedAmountCents").asInt());}
        if(id.equals("A65")){assertEquals("NO_SHOW",data.path("status").asText());assertTrue(data.path("noShowAt").isTextual());}
        if(id.equals("A66")){assertEquals("CANCELLED",data.path("status").asText());assertEquals("REJECTED",data.path("refundStatus").asText());assertEquals("隔离酒店处理",data.path("refundRejectionReason").asText());}
        if(p.status()==200 && p.shape().equals("id") && e.path().contains("{")){var match=Pattern.compile("/(\\d+)(?=/|$)").matcher(p.path().split("\\?")[0]);assertTrue(match.find());assertEquals(match.group(1),data.path("id").asText());}
        String status=switch(id){case "U20"->"PENDING_PAYMENT";case "U23"->"CONFIRMED";case "U24","A36"->"CANCELLED";case "A37"->"COMPLETED";case "U28","U30","A13","A26","A43","A48"->"DRAFT";case "U31","U35"->"PENDING";case "A15","A28","A45","A50","A54","A57"->"HIDDEN";case "A53","A56"->"PUBLISHED";default->null;};if(status!=null)assertEquals(status,data.path("status").asText());
    }
    void assertRegistration(Endpoint endpoint, Plan plan) {
        var path=PathContainer.parsePath(plan.path().split("\\?")[0]);
        var method=RequestMethod.valueOf(endpoint.method());
        var specificity=Comparator.comparing(RouteMatch::pattern,PathPattern.SPECIFICITY_COMPARATOR);
        var matches=mappings.getHandlerMethods().entrySet().stream()
            .filter(entry->entry.getKey().getMethodsCondition().getMethods().contains(method))
            .filter(entry->entry.getKey().getPathPatternsCondition()!=null)
            .flatMap(entry->entry.getKey().getPathPatternsCondition().getPatterns().stream()
                .filter(pattern->pattern.matches(path))
                .map(pattern->new RouteMatch(pattern,entry.getValue())))
            .sorted(specificity).toList();
        assertFalse(matches.isEmpty(),"设计路由未注册");
        var best=matches.get(0);
        assertTrue(matches.size()==1||specificity.compare(best,matches.get(1))<0,"设计路由没有唯一的最具体匹配");
        if(endpoint.id().equals("U42"))assertEquals(endpoint.path(),best.pattern().getPatternString());
        var handler=best.handler();
        row.put("handler",handler.getBeanType().getSimpleName()+"#"+handler.getMethod().getName());
    }
    @ParameterizedTest(name="{0}") @MethodSource("endpoints") void completeMatrix(Endpoint e)throws Exception {
        row=m("id",e.id(),"method",e.method(),"path",e.path(),"checks",new ArrayList<Map<String,Object>>());rows.add(row);Plan p=normal(e);String role=role(e);String token=role.equals("ADMIN")?adminToken:role.equals("USER")||role.equals("BOTH")||e.id().equals("C02")?userToken:null;
        row.put("role",role);row.put("responseShape",p.shape());
        record("registration","设计路径唯一匹配最具体的业务控制器",()->assertRegistration(e,p));
        if(Set.of("ADMIN","USER","BOTH").contains(role)){
            record("authentication","未登录拒绝",()->request(p,null,401,"UNAUTHENTICATED"));
            if(!role.equals("BOTH"))record("role","另一主体类型拒绝",()->request(p,role.equals("ADMIN")?userToken:adminToken,403,"FORBIDDEN"));else record("role","管理员可传资源图，普通用户不可传管理资源图",()->{var resource=new Plan(p.method(),p.path(),"RESOURCE_IMAGE",201,p.shape());request(resource,adminToken,201,"OK");request(resource,userToken,403,"FORBIDDEN");});
        }else if(role.equals("PUBLIC")){record("role",Set.of("U25","U26","U41").contains(e.id())?"可选普通用户会话有效，管理员身份不能作为游客":"公开接口接受有效用户和管理员会话",()->{for(String valid:List.of(userToken,adminToken)){Plan request=p;if(e.id().equals("U41")){var body=m();((Map<?,?>)p.body()).forEach((k,v)->body.put(k.toString(),v));body.put("eventId",UUID.randomUUID().toString());request=new Plan(p.method(),p.path(),body,p.status(),p.shape());}boolean forbidden=valid.equals(adminToken)&&Set.of("U25","U26","U41").contains(e.id());request(request,valid,forbidden?403:p.status(),forbidden?"FORBIDDEN":"OK");}});}
        else if(role.equals("LOGIN")){na("authentication","公开登录入口接受凭证字段，旧Bearer不作为登录前提");na("role","用户和管理员分别通过各自登录入口建立身份");}
        if(!Set.of("LOGIN","SIGNED").contains(role) && !Set.of("U04","A03").contains(e.id())){
            record("authentication","伪造Token拒绝",()->request(p,"forged-matrix-token",401,"UNAUTHENTICATED"));
            record("authentication","过期Token拒绝",()->request(p,expiredToken,401,"UNAUTHENTICATED"));
            record("authentication","撤销Token拒绝",()->request(p,revokedToken,401,"UNAUTHENTICATED"));
            record("authentication","停用主体拒绝",()->{db.update("UPDATE app_user SET status='DISABLED' WHERE id=?",other);try{request(p,otherToken,403,"ACCOUNT_DISABLED");}finally{db.update("UPDATE app_user SET status='ENABLED' WHERE id=?",other);}});
        }
        if(e.id().equals("U42")){
            record("validation","房间数为零时拒绝",()->request(
                new Plan(p.method(),p.path().replace("quantity=1","quantity=0"),null,400,p.shape()),token,400,"INVALID_ARGUMENT"));
            record("validation","离店日期等于入住日期时拒绝",()->request(
                new Plan(p.method(),p.path().replace("checkOut="+day,"checkOut="+day.minusDays(1)),null,400,p.shape()),token,400,"INVALID_ARGUMENT"));
        }
        if(Set.of("U22","U23","U24","U29","U30","U31","U32","U37","U44","U45").contains(e.id()) || e.id().equals("C02"))record("ownership","另一有效用户访问本人对象仍为404",()->request(p,otherToken,404,"NOT_FOUND"));
        else if(Set.of("U02","U03").contains(e.id()))record("ownership","身份从会话派生，另一用户只读取或修改自己",()->assertEquals(s(other),request(p,otherToken,200,"OK").path("id").asText()));
        else if(Set.of("U20","U28","U35").contains(e.id()))record("ownership","拒绝请求体伪造userId",()->{var body=m();((Map<?,?>)p.body()).forEach((k,v)->body.put(k.toString(),v));body.put("userId",s(other));request(new Plan(p.method(),p.path(),body,p.status(),p.shape()),token,400,"INVALID_ARGUMENT");});
        else if(Set.of("U21","U27","U36","U39","U46").contains(e.id()))record("ownership","额外userId查询参数不扩大本人列表",()->{var data=request(new Plan(p.method(),p.path()+"?userId="+other,p.body(),200,p.shape()),token,200,"OK");assertShape(e,p,data);});
        else if(e.id().equals("U33"))record("ownership","取消本人点赞不删除他人点赞",()->{request(p,otherToken,200,"OK");request(new Plan(p.method(),p.path(),m("liked",false),200,p.shape()),userToken,200,"OK");assertEquals(1,db.queryForObject("SELECT COUNT(*) FROM note_like WHERE user_id=? AND note_id=?",Integer.class,other,published));});
        else if(e.id().equals("U38"))record("ownership","取消自己的收藏不影响另一用户收藏",()->{request(new Plan(p.method(),p.path(),m("favorite",false),200,p.shape()),otherToken,200,"OK");assertEquals(1,db.queryForObject("SELECT COUNT(*) FROM scenic_favorite WHERE user_id=? AND scenic_id=?",Integer.class,user,spot));});
        else if(e.id().equals("C03"))record("ownership","签名绑定subject，篡改主体拒绝",()->request(new Plan("GET",p.path().replace("subject="+user+"&","subject="+other+"&"),null,403,"id"),null,403,"FORBIDDEN"));
        else na("ownership",role.equals("ADMIN")?"后台资源由管理员工作区共同维护，无作者专属权限；本人账户接口仅使用当前会话":role.equals("PUBLIC")?"公开资源无本人归属限制；可见性由资源发布状态约束":e.id().equals("U33")||e.id().equals("U38")?"公开目标可互动，用户归属由当前会话派生，不能指定他人主体":"接口没有可选择的他人私有对象参数");
        Plan bad=invalid(e,p);if(bad==null)na("validation","此接口无业务请求字段，未知查询参数不构成约定的校验失败");else{
            record("validation","缺字段、非法编号/分页/日期或未知JSON字段拒绝",()->request(bad,token,400,"INVALID_ARGUMENT"));
            if(Set.of("ADMIN","USER","BOTH").contains(role)){
                record("authentication","错误参数不能绕过未登录检查",()->request(bad,null,401,"UNAUTHENTICATED"));
                if(!role.equals("BOTH"))record("role","错误参数不能绕过主体类型检查",()->request(bad,role.equals("ADMIN")?userToken:adminToken,403,"FORBIDDEN"));
            }
        }
        if(e.id().equals("C02")){
            record("authentication","私有未引用图片匿名为404",()->request(p,null,404,"NOT_FOUND"));
            record("role","管理员可访问私有文件",()->request(p,adminToken,200,"OK"));
            record("normal","公开游记图片可以匿名续签，下架使旧链接失效",()->{
                db.update("UPDATE file_asset SET status='ACTIVE' WHERE id=?",privateImage);
                db.update("INSERT INTO note_image(note_id,asset_id,sort_order,created_at,updated_at) VALUES (?,?,0,NOW(),NOW())",published,privateImage);
                var access=request(p,null,200,"OK");
                String renewed=access.path("url").asText();
                assertTrue(renewed.contains("scope=PUBLIC_NOTE"));
                request(new Plan("GET",renewed,null,200,"media"),null,200,"OK");
                db.update("UPDATE travel_note SET status='HIDDEN' WHERE id=?",published);
                request(p,null,404,"NOT_FOUND");
                request(new Plan("GET",renewed,null,404,"media"),null,404,"NOT_FOUND");
            });
        }
        if(e.id().equals("C03")){
            na("role","媒体流以短期签名能力授权，不采用普通业务Token");record("authentication","媒体签名篡改拒绝",()->request(new Plan("GET",p.path()+"0",null,403,"id"),null,403,"FORBIDDEN"));
            record("authentication","合法签名过期返回独立MEDIA_LINK_EXPIRED",()->{long expiry=Instant.now().minusSeconds(1).getEpochSecond();String text=privateImage+":PRIVATE_USER:"+user+":0:"+expiry;Mac hmac=Mac.getInstance("HmacSHA256");hmac.init(new SecretKeySpec(mediaSecret.getBytes(StandardCharsets.UTF_8),"HmacSHA256"));String signature=HexFormat.of().formatHex(hmac.doFinal(text.getBytes(StandardCharsets.UTF_8)));request(new Plan("GET","/api/v1/media/"+privateImage+"?scope=PRIVATE_USER&subject="+user+"&ref=0&exp="+expiry+"&signature="+signature,null,401,"id"),null,401,"MEDIA_LINK_EXPIRED");});
            record("normal","公开音频Range返回206及正确100字节",()->request(new Plan("GET",media.link(audioAsset,"PUBLIC_AUDIO",0,audio),null,206,"range"),null,206,"OK"));
        }
        if(Set.of("U07","U14","U17","U26","U34").contains(e.id()))record("normal","未发布父资源不可公开读取",()->{
            String hidden=switch(e.id()){case "U07"->"/spots/"+hiddenSpot;case "U14"->"/spots/"+hiddenSpot+"/audios";case "U17"->"/spots/"+hiddenSpot+"/tickets";case "U26"->"/notes/"+draft;default->"/notes/"+draft+"/comments";};request(plan("GET",hidden,null,404,"id"),null,404,"NOT_FOUND");
        });
        if(Set.of("U09","U11","U16","U18","U19").contains(e.id()))record("normal","下架父资源使原详情或可售查询失效",()->{
            String table=switch(e.id()){case "U09"->"article";case "U11"->"activity";case "U16","U19"->"hotel";default->"scenic_spot";};long target=switch(e.id()){case "U09"->article;case "U11"->activity;case "U16","U19"->hotel;default->spot;};
            db.update("UPDATE "+table+" SET status='HIDDEN' WHERE id=?",target);try{request(p,null,404,"NOT_FOUND");}finally{db.update("UPDATE "+table+" SET status='PUBLISHED' WHERE id=?",target);}
        });
        if(e.id().equals("A37")){orders.act(orderNo,user,null,"DEMO_PAY",null);doReturn(day.atTime(10,0)).when(clock).now();}
        record("normal","正确主体请求、真实业务效果、DTO与响应包装",()->{var data=request(p,token,p.status(),"OK");assertShape(e,p,data);
            if(Set.of("U04","A03").contains(e.id()))request(p,token,200,"OK");
            if(e.id().equals("A04")){request(plan("GET","/admin/me",null,401,"profile"),adminToken,401,"UNAUTHENTICATED");assertNotNull(auth.login(prefix,"MatrixChanged_1234").get("token"));}
            if(e.id().equals("U20")){assertEquals(user,db.queryForObject("SELECT user_id FROM booking_order WHERE order_no=?",Long.class,data.path("orderNo").asText()));request(p,token,200,"OK");}
            if(Set.of("U28","U35").contains(e.id()))assertEquals(user,db.queryForObject("SELECT user_id FROM "+(e.id().equals("U28")?"travel_note":"note_comment")+" WHERE id=?",Long.class,Long.parseLong(data.path("id").asText())));
            if(e.id().equals("C01")){assertEquals("USER",db.queryForObject("SELECT owner_type FROM file_asset WHERE id=?",String.class,Long.parseLong(data.path("id").asText())));assertEquals(user,db.queryForObject("SELECT owner_user_id FROM file_asset WHERE id=?",Long.class,Long.parseLong(data.path("id").asText())));}
        });
        @SuppressWarnings("unchecked") var checks=(List<Map<String,Object>>)row.get("checks");assertTrue(checks.stream().noneMatch(c->"FAIL".equals(c.get("result"))),e.id()+"失败项："+checks.stream().filter(c->"FAIL".equals(c.get("result"))).map(c->c.get("axis")).toList());
    }
    @AfterAll void report()throws Exception {
        if(upstream!=null)upstream.stop(0);
        long failed=rows.stream().flatMap(r->((List<Map<String,Object>>)r.get("checks")).stream()).filter(c->c.get("result").equals("FAIL")).count();
        var report=m("at",OffsetDateTime.now(ZoneOffset.ofHours(8)).toString(),"scope","Spring MockMvc + fresh isolated real MySQL; WeChatGateway stub and local Tencent HTTP stub; not live external services or real device", "designSha256",AuthService.sha(Files.readAllBytes(DESIGN)),"endpoints",rows.size(),"failedChecks",failed,"complete",rows.size()==ENDPOINT_COUNT&&failed==0,"items",rows);
        Files.writeString(Path.of(System.getProperty("m6.contract.report","../验收记录/M6_T36_接口矩阵.json")),json.writerWithDefaultPrettyPrinter().writeValueAsString(report));
    }
}
