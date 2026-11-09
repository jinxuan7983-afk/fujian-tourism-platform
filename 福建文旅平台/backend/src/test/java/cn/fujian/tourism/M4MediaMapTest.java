package cn.fujian.tourism;

import cn.fujian.tourism.auth.AuthService;
import cn.fujian.tourism.catalog.*;
import cn.fujian.tourism.common.*;
import cn.fujian.tourism.geo.MapService;
import cn.fujian.tourism.media.*;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.sun.net.httpserver.HttpServer;
import java.io.*;
import java.math.BigDecimal;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.util.*;
import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;
import org.junit.jupiter.api.*;
import org.junit.jupiter.api.condition.EnabledIfSystemProperty;
import org.slf4j.MDC;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.http.ResponseEntity;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.mock.web.MockMultipartFile;
import org.springframework.core.io.Resource;
import static org.junit.jupiter.api.Assertions.*;

/** M4地图与音频：媒体类型与时长、公开可见性、Range与签名过期、路线适配与上游失败。 */
@SpringBootTest(properties={"app.order-expiry-enabled=false","app.media-cleanup-enabled=false","app.demo-payment-enabled=true","app.order-phone-key=AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA="})
@EnabledIfSystemProperty(named="database.tests",matches="true")
class M4MediaMapTest {
    @Autowired JdbcTemplate db;@Autowired AuthService auth;@Autowired MediaService media;@Autowired AudioService audios;
    @Autowired ObjectMapper json;@Autowired @Value("${app.media-secret}") String mediaSecret;@Autowired @Value("${app.media-dir}") String mediaDir;
    String prefix;long admin,secondAdmin,category,spot,cover;List<Long> extraSpots=new ArrayList<>();HttpServer stub;
    @BeforeEach void setup()throws Exception {
        prefix="m4_"+UUID.randomUUID().toString().substring(0,12);MDC.put("requestId",prefix);
        admin=addAdmin(prefix+"_a");secondAdmin=addAdmin(prefix+"_b");
        db.update("INSERT INTO scenic_category(name,created_at,updated_at) VALUES (?,NOW(),NOW())",prefix);category=db.queryForObject("SELECT id FROM scenic_category WHERE name=?",Long.class,prefix);
        cover=uploadImage(admin);
        db.update("INSERT INTO scenic_spot(category_id,name,city,address,latitude,longitude,summary,description,open_hours,cover_asset_id,gallery_asset_ids,status,created_at,updated_at) VALUES (?,?,'福州','M4虚构地点',26.0806,119.2965,'测试资源','仅测试','仅测试',?,'[]','PUBLISHED',NOW(),NOW())",category,prefix,cover);
        spot=db.queryForObject("SELECT id FROM scenic_spot WHERE name=?",Long.class,prefix);
    }
    @AfterEach void remove()throws Exception {
        if(stub!=null)stub.stop(0);
        db.update("DELETE FROM scenic_audio WHERE scenic_id IN (SELECT id FROM scenic_spot WHERE name LIKE ?)",prefix+"%");
        db.update("DELETE FROM scenic_spot WHERE id=? OR name LIKE ?",spot,prefix+"_trunc%");
        db.update("DELETE FROM scenic_category WHERE id=?",category);
        db.update("DELETE FROM auth_session WHERE admin_id IN (?,?)",admin,secondAdmin);
        var keys=db.queryForList("SELECT storage_key FROM file_asset WHERE owner_admin_id IN (?,?)",String.class,admin,secondAdmin);
        for(String key:keys)try{java.nio.file.Files.deleteIfExists(java.nio.file.Path.of(mediaDir).resolve(key));}catch(java.io.IOException ignored) {}
        db.update("DELETE FROM file_asset WHERE owner_admin_id IN (?,?)",admin,secondAdmin);
        db.update("DELETE FROM admin_user WHERE id IN (?,?)",admin,secondAdmin);
    }
    long addAdmin(String username) {
        db.update("INSERT INTO admin_user(username,password_hash,display_name,created_at,updated_at) VALUES (?,?,'M4虚构管理员',NOW(),NOW())",username,auth.hashPassword("FixtureOnly_12345678"));
        return db.queryForObject("SELECT id FROM admin_user WHERE username=?",Long.class,username);
    }
    long uploadImage(long owner)throws Exception {
        var out=new ByteArrayOutputStream();javax.imageio.ImageIO.write(new java.awt.image.BufferedImage(2,2,java.awt.image.BufferedImage.TYPE_INT_RGB),"png",out);
        return Long.parseLong(media.upload(new MockMultipartFile("file","m4.png","image/png",out.toByteArray()),"RESOURCE_IMAGE",owner).get("id").toString());
    }
    long uploadAudio(long owner,byte[] data,String name)throws Exception {
        return Long.parseLong(media.upload(new MockMultipartFile("file",name,"audio/mpeg",data),"AUDIO",owner).get("id").toString());
    }
    Map<String,Object> audio(long assetId,String title,String status,int order,Integer version) {
        return audios.create(spot,new AudioService.AudioWrite(Long.toString(assetId),title,"与音频一致的文字稿",order,status,version),admin);
    }

    /** 构造真实MP3帧序列：44.1kHz、Layer III，帧数决定时长；测试不依赖外部音频文件。 */
    static byte[] mp3(int frames,int bitrateIndex,int frameLength) {
        byte[] data=new byte[frames*frameLength];
        for(int i=0;i<frames;i++) {
            int base=i*frameLength;
            data[base]=(byte)0xFF;data[base+1]=(byte)0xFB;data[base+2]=(byte)(bitrateIndex<<4);data[base+3]=0;
        }
        return data;
    }
    /** 构造只包含ftyp与moov/mvhd的最小M4A，时长由timescale与duration决定。 */
    static byte[] m4a(int timescale,int duration) {
        byte[] mvhdPayload=new byte[100];
        mvhdPayload[3]=0;mvhdPayload[4]=0;
        putInt(mvhdPayload,12,timescale);putInt(mvhdPayload,16,duration);
        byte[] moov=box("moov",box("mvhd",mvhdPayload));
        byte[] ftyp=box("ftyp",("M4A "+"\u0000\u0000\u0000\u0000"+"M4A "+"isom").getBytes(StandardCharsets.US_ASCII));
        byte[] out=new byte[ftyp.length+moov.length];System.arraycopy(ftyp,0,out,0,ftyp.length);System.arraycopy(moov,0,out,ftyp.length,moov.length);
        return out;
    }
    static byte[] box(String type,byte[] payload) {
        byte[] out=new byte[8+payload.length];putInt(out,0,8+payload.length);System.arraycopy(type.getBytes(StandardCharsets.US_ASCII),0,out,4,4);System.arraycopy(payload,0,out,8,payload.length);return out;
    }
    static void putInt(byte[] data,int offset,int value) {
        data[offset]=(byte)(value>>>24);data[offset+1]=(byte)(value>>>16);data[offset+2]=(byte)(value>>>8);data[offset+3]=(byte)value;
    }

    @Test void audioMetaReadsRealDurationAndRejectsDisguisedFiles()throws Exception {
        var result=media.upload(new MockMultipartFile("file","a.mp3","audio/mpeg",mp3(100,9,417)),"AUDIO",admin);
        assertEquals("audio/mpeg",result.get("mimeType"));
        assertEquals(3,result.get("durationSeconds"),"100帧×1152/44100≈2.6秒，四舍五入为3秒");
        var m4a=media.upload(new MockMultipartFile("file","b.m4a","audio/mp4",m4a(1000,3500)),"AUDIO",admin);
        assertEquals("audio/mp4",m4a.get("mimeType"));assertEquals(4,m4a.get("durationSeconds"));
        var png=new ByteArrayOutputStream();javax.imageio.ImageIO.write(new java.awt.image.BufferedImage(2,2,java.awt.image.BufferedImage.TYPE_INT_RGB),"png",png);
        assertThrows(Problem.class,()->media.upload(new MockMultipartFile("file","fake.mp3","audio/mpeg",png.toByteArray()),"AUDIO",admin));
        var shortFrames=new byte[300];Arrays.fill(shortFrames,(byte)0);
        assertThrows(Problem.class,()->media.upload(new MockMultipartFile("file","bad.mp3","audio/mpeg",shortFrames),"AUDIO",admin));
        var tooLong=mp3(69352,1,104);
        var error=assertThrows(Problem.class,()->media.upload(new MockMultipartFile("file","long.mp3","audio/mpeg",tooLong),"AUDIO",admin));
        assertEquals(400,error.status);assertEquals("INVALID_ARGUMENT",error.code);
    }

    @Test void audioOwnershipAndVisibilityFollowSpotAndStatus()throws Exception {
        long asset=uploadAudio(admin,mp3(100,9,417),"a.mp3");
        var created=audio(asset,"演示讲解","ENABLED",1,null);
        assertEquals(3,((Number)created.get("durationSeconds")).intValue());assertEquals("ENABLED",created.get("status"));
        var publicList=audios.published(spot);
        assertEquals(1,publicList.size());assertEquals("演示讲解",publicList.get(0).get("title"));
        assertTrue(publicList.get(0).get("url").toString().contains("scope=PUBLIC_AUDIO"));

        var other=assertThrows(Problem.class,()->audios.create(spot,new AudioService.AudioWrite(Long.toString(uploadImage(secondAdmin)),"他人资源","文字稿",1,"ENABLED",null),admin));
        assertEquals(400,other.status);

        var row=db.queryForMap("SELECT * FROM scenic_audio WHERE id=?",Long.parseLong(created.get("id").toString()));
        var patched=audios.update(Long.parseLong(created.get("id").toString()),new AudioService.AudioWrite(Long.toString(asset),"演示讲解","文字稿",1,"DISABLED",((Number)row.get("version")).intValue()),admin);
        assertEquals("DISABLED",patched.get("status"));assertTrue(audios.published(spot).isEmpty());
        var conflict=assertThrows(Problem.class,()->audios.update(Long.parseLong(created.get("id").toString()),new AudioService.AudioWrite(Long.toString(asset),"演示讲解","文字稿",1,"ENABLED",1),admin));
        assertEquals("VERSION_CONFLICT",conflict.code);

        db.update("UPDATE scenic_audio SET status='ENABLED' WHERE id=?",Long.parseLong(created.get("id").toString()));
        db.update("UPDATE scenic_spot SET status='HIDDEN' WHERE id=?",spot);
        assertEquals("NOT_FOUND",assertThrows(Problem.class,()->audios.published(spot)).code);
    }

    @Test void replacingAudioDisablesOldAssetOnlyWhenUnreferenced()throws Exception {
        long first=uploadAudio(admin,mp3(100,9,417),"a.mp3"),second=uploadAudio(admin,mp3(120,9,417),"b.mp3");
        var created=audio(first,"旧讲解","ENABLED",1,null);
        long audioId=Long.parseLong(created.get("id").toString());
        audios.update(audioId,new AudioService.AudioWrite(Long.toString(second),"新讲解","新文字稿",1,"ENABLED",1),admin);
        assertEquals("DELETED",db.queryForObject("SELECT status FROM file_asset WHERE id=?",String.class,first));
        assertEquals("ACTIVE",db.queryForObject("SELECT status FROM file_asset WHERE id=?",String.class,second));
        assertEquals(3,db.queryForObject("SELECT duration_seconds FROM scenic_audio WHERE id=?",Integer.class,audioId));
    }

    @Test void mediaLinkSupportsRangeAndExpiresWithSignedMessage()throws Exception {
        long asset=uploadAudio(admin,mp3(300,9,417),"a.mp3");
        var created=audio(asset,"Range讲解","ENABLED",1,null);
        long audioId=Long.parseLong(created.get("id").toString());
        String url=audios.published(spot).get(0).get("url").toString();
        Map<String,String> query=query(url);
        ResponseEntity<Resource> full=media.read(asset,"PUBLIC_AUDIO",0,audioId,Long.parseLong(query.get("exp")),query.get("signature"),null);
        assertEquals(200,full.getStatusCode().value());assertEquals("audio/mpeg",Objects.requireNonNull(full.getHeaders().getContentType()).toString());
        ResponseEntity<Resource> part=media.read(asset,"PUBLIC_AUDIO",0,audioId,Long.parseLong(query.get("exp")),query.get("signature"),"bytes=0-199");
        assertEquals(206,part.getStatusCode().value());
        assertEquals("bytes 0-199/"+(300*417),part.getHeaders().getFirst("Content-Range"));
        long past=Instant.now().minusSeconds(5).getEpochSecond();
        String expired=sign(asset+":PUBLIC_AUDIO:0:"+audioId+":"+past);
        var gone=assertThrows(Problem.class,()->media.read(asset,"PUBLIC_AUDIO",0,audioId,past,expired,null));
        assertEquals(401,gone.status);assertEquals("MEDIA_LINK_EXPIRED",gone.code);
        db.update("UPDATE scenic_audio SET status='DISABLED' WHERE id=?",audioId);
        assertEquals("NOT_FOUND",assertThrows(Problem.class,()->media.read(asset,"PUBLIC_AUDIO",0,audioId,Long.parseLong(query.get("exp")),query.get("signature"),null)).code);
    }
    String sign(String value)throws Exception {
        Mac mac=Mac.getInstance("HmacSHA256");mac.init(new SecretKeySpec(mediaSecret.getBytes(StandardCharsets.UTF_8),"HmacSHA256"));
        return HexFormat.of().formatHex(mac.doFinal(value.getBytes(StandardCharsets.UTF_8)));
    }
    static Map<String,String> query(String url) {
        Map<String,String> out=new HashMap<>();
        for(String pair:url.substring(url.indexOf('?')+1).split("&")){String[] kv=pair.split("=",2);out.put(kv[0],kv[1]);}
        return out;
    }

    @Test void mapBoundsAreAllOrNothingAndOnlyPublishedSpots() {
        MapService maps=new MapService(db,json,"","http://127.0.0.1:1",800,false,"http://127.0.0.1:1",800);
        assertThrows(Problem.class,()->maps.spots(23.0,null,115.0,121.0,""));
        assertThrows(Problem.class,()->maps.spots(24.0,23.0,115.0,121.0,""));
        assertThrows(Problem.class,()->maps.spots(23.0,29.0,120.0,115.0,""));
        assertThrows(Problem.class,()->maps.spots(23.0,29.0,115.0,121.0,"福".repeat(40)));
        var result=maps.spots(23.3,28.6,115.6,120.8,"");
        @SuppressWarnings("unchecked") var items=(List<Map<String,Object>>)result.get("items");
        assertTrue(items.stream().anyMatch(item->spot==Long.parseLong(item.get("id").toString())));
        assertFalse((Boolean)result.get("truncated"));
        db.update("UPDATE scenic_spot SET status='HIDDEN' WHERE id=?",spot);
        @SuppressWarnings("unchecked") var hidden=(List<Map<String,Object>>)maps.spots(23.3,28.6,115.6,120.8,"").get("items");
        assertTrue(hidden.stream().noneMatch(item->spot==Long.parseLong(item.get("id").toString())));
    }

    @Test void mapStopsAtTwoHundredMarkers() {
        var args=new ArrayList<Object[]>();
        for(int i=0;i<205;i++)args.add(new Object[]{category,prefix+"_trunc"+i,new BigDecimal("26.081000"),new BigDecimal("119.291000"),cover});
        db.batchUpdate("INSERT INTO scenic_spot(category_id,name,city,address,latitude,longitude,summary,description,open_hours,cover_asset_id,gallery_asset_ids,status,created_at,updated_at) VALUES (?,?,'福州','M4截断测试',?,?,'仅测试','仅测试','仅测试',?,'[]','PUBLISHED',NOW(),NOW())",args);
        MapService maps=new MapService(db,json,"","http://127.0.0.1:1",800,false,"http://127.0.0.1:1",800);
        var result=maps.spots(26.0,26.2,119.2,119.4,"");
        assertEquals(200,((List<?>)result.get("items")).size());
        assertEquals(true,result.get("truncated"));
    }

    @Test void routeParsesTencentContractAndConvertsUnits()throws Exception {
        // 与腾讯官方Direction文档一致：result.routes，首对为十进制度、后续为微度差分。
        stub=stub(200,"{\"status\":0,\"result\":{\"routes\":[{\"distance\":1523,\"duration\":18.5,\"polyline\":[26.080600,119.296500,120,80,-60,40],\"steps\":[{\"instruction\":\"沿南后街向北步行\",\"distance\":300},{\"instruction\":\"到达西湖公园\",\"distance\":1223}]}]}}");
        MapService maps=new MapService(db,json,"test-key",stubUrl(),1200,false,stubUrl(),1200);
        var result=maps.route(new BigDecimal("26.080600"),new BigDecimal("119.296500"),Long.toString(spot),"WALKING");
        assertEquals("WALKING",result.get("mode"));assertEquals(1523L,result.get("distanceMeters"));assertEquals(1110L,result.get("durationSeconds"));
        @SuppressWarnings("unchecked") var points=(List<Map<String,Object>>)result.get("points");
        assertEquals(3,points.size());
        assertEquals(26.08072,((Number)points.get(1).get("latitude")).doubleValue(),1e-6);
        assertEquals(119.29658,((Number)points.get(1).get("longitude")).doubleValue(),1e-6);
        @SuppressWarnings("unchecked") var steps=(List<Map<String,Object>>)result.get("steps");
        assertEquals(2,steps.size());assertEquals("沿南后街向北步行",steps.get(0).get("instruction"));
        var driving=maps.route(new BigDecimal("26.080600"),new BigDecimal("119.296500"),Long.toString(spot),"DRIVING");
        assertEquals("DRIVING",driving.get("mode"));assertEquals(result.get("points"),driving.get("points"));
    }

    @Test void officialPolylineRejectsOddNonNumericAndOutOfBoundsCoordinates()throws Exception {
        for(String polyline:List.of("[26.08,119.29,10]","[26.08,\"bad\"]","[91,119]","[26,181]","[[26080600,119296500]]")){
            stub=stub(200,"{\"status\":0,\"result\":{\"routes\":[{\"distance\":1,\"duration\":1,\"polyline\":"+polyline+"}]}}");
            var error=assertThrows(Problem.class,()->new MapService(db,json,"test-key",stubUrl(),1200,false,stubUrl(),1200).route(new BigDecimal("26.08"),new BigDecimal("119.29"),Long.toString(spot),"WALKING"));
            assertEquals("NO_ROUTE",error.code);stub.stop(0);stub=null;
        }
    }

    @Test void routeMapsUpstreamFailuresWithoutLeakingKey()throws Exception {
        stub=stub(200,"{\"status\":120,\"message\":\"此key每日调用量已达到上限\"}");
        MapService quota=new MapService(db,json,"secret-key-value",stubUrl(),1200,false,stubUrl(),1200);
        var limited=assertThrows(Problem.class,()->quota.route(new BigDecimal("26.0806"),new BigDecimal("119.2965"),Long.toString(spot),"WALKING"));
        assertEquals(503,limited.status);assertEquals("UPSTREAM_UNAVAILABLE",limited.code);assertFalse(limited.getMessage().contains("secret-key-value"));

        stub.stop(0);stub=stub(200,"{\"status\":0,\"routes\":[]}");
        var empty=assertThrows(Problem.class,()->new MapService(db,json,"k",stubUrl(),1200,false,stubUrl(),1200).route(new BigDecimal("26.0806"),new BigDecimal("119.2965"),Long.toString(spot),"DRIVING"));
        assertEquals("NO_ROUTE",empty.code);

        stub.stop(0);stub=stub(1500,"{\"status\":0,\"routes\":[]}");
        var timeout=assertThrows(Problem.class,()->new MapService(db,json,"k",stubUrl(),300,false,stubUrl(),300).route(new BigDecimal("26.0806"),new BigDecimal("119.2965"),Long.toString(spot),"WALKING"));
        assertEquals(504,timeout.status);assertEquals("UPSTREAM_TIMEOUT",timeout.code);
    }

    @Test void routeFallsBackToOsrmWhenTencentQuotaExhausted()throws Exception {
        stub=stub(200,"{\"status\":121,\"message\":\"此key每日调用量已达到上限\"}");
        HttpServer osrm=HttpServer.create(new InetSocketAddress("127.0.0.1",0),0);
        osrm.createContext("/routed-foot/route/v1/",exchange->{
            String body="{\"code\":\"Ok\",\"routes\":[{\"distance\":1615.1,\"duration\":1292.2,"
                +"\"geometry\":{\"coordinates\":[[119.2965,26.0806],[119.2940,26.0850],[119.2910,26.0908]]},"
                +"\"legs\":[{\"steps\":[{\"name\":\"南后街\",\"distance\":420.0},{\"name\":\"湖滨路\",\"distance\":1195.1}]}]}]}";
            byte[] payload=body.getBytes(StandardCharsets.UTF_8);
            exchange.getResponseHeaders().add("Content-Type","application/json;charset=utf-8");
            exchange.sendResponseHeaders(200,payload.length);exchange.getResponseBody().write(payload);exchange.close();
        });
        osrm.start();
        try{
            MapService maps=new MapService(db,json,"test-key",stubUrl(),1500,true,"http://127.0.0.1:"+osrm.getAddress().getPort(),1500);
            var result=maps.route(new BigDecimal("26.080600"),new BigDecimal("119.296500"),Long.toString(spot),"WALKING");
            assertEquals("OSRM",result.get("provider"));
            assertEquals(1615L,result.get("distanceMeters"));
            assertEquals(1292L,result.get("durationSeconds"));
            @SuppressWarnings("unchecked") var points=(List<Map<String,Object>>)result.get("points");
            assertEquals(3,points.size());
            double lat=((Number)points.get(0).get("latitude")).doubleValue();
            double lng=((Number)points.get(0).get("longitude")).doubleValue();
            assertTrue(lat>26.0755 && lat<26.0795,"WGS84需转换为GCJ02（福州偏移约-0.0031）："+lat);
            assertTrue(lng>119.2995 && lng<119.3035,"WGS84需转换为GCJ02（福州偏移约+0.0048）："+lng);
            @SuppressWarnings("unchecked") var steps=(List<Map<String,Object>>)result.get("steps");
            assertEquals("沿南后街前行",steps.get(0).get("instruction"));
        } finally { osrm.stop(0); }
    }

    @Test void routeRejectsBadInputBeforeCallingUpstream()throws Exception {
        stub=stub(200,"{\"status\":0,\"routes\":[]}");
        MapService maps=new MapService(db,json,"k",stubUrl(),1200,false,stubUrl(),1200);
        assertThrows(Problem.class,()->maps.route(new BigDecimal("26.0806"),new BigDecimal("119.2965"),Long.toString(spot),"FLYING"));
        assertThrows(Problem.class,()->maps.route(new BigDecimal("91"),new BigDecimal("119.2965"),Long.toString(spot),"WALKING"));
        assertThrows(Problem.class,()->maps.route(new BigDecimal("26.0806"),new BigDecimal("119.2965"),"abc","WALKING"));
        db.update("UPDATE scenic_spot SET status='DRAFT' WHERE id=?",spot);
        assertEquals("NOT_FOUND",assertThrows(Problem.class,()->maps.route(new BigDecimal("26.0806"),new BigDecimal("119.2965"),Long.toString(spot),"WALKING")).code);
        assertEquals(0,calls);
    }
    int calls=0;
    HttpServer stub(long delayMs,String body)throws IOException {
        HttpServer server=HttpServer.create(new InetSocketAddress("127.0.0.1",0),0);
        server.createContext("/ws/direction/v1/",exchange->{
            calls++;
            try{if(delayMs>0)Thread.sleep(delayMs);}catch(InterruptedException e){Thread.currentThread().interrupt();}
            byte[] payload=body.getBytes(StandardCharsets.UTF_8);
            exchange.getResponseHeaders().add("Content-Type","application/json;charset=utf-8");
            try{exchange.sendResponseHeaders(200,payload.length);exchange.getResponseBody().write(payload);}catch(IOException ignored){}finally{exchange.close();}
        });
        server.start();return server;
    }
    String stubUrl() { return "http://127.0.0.1:"+stub.getAddress().getPort(); }
}
