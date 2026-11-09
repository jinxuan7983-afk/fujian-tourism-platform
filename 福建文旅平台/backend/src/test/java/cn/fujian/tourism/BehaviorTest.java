package cn.fujian.tourism;

import cn.fujian.tourism.auth.*;
import cn.fujian.tourism.behavior.BehaviorService;
import cn.fujian.tourism.common.*;
import cn.fujian.tourism.media.MediaService;
import java.nio.file.*;
import java.time.*;
import java.util.*;
import java.util.concurrent.*;
import org.junit.jupiter.api.*;
import org.junit.jupiter.api.condition.EnabledIfSystemProperty;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.mock.web.MockHttpServletRequest;
import org.springframework.mock.web.MockMultipartFile;
import org.springframework.test.context.bean.override.mockito.*;
import org.springframework.test.web.servlet.MockMvc;
import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.*;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.*;

@SpringBootTest(properties="app.media-cleanup-enabled=false")
@AutoConfigureMockMvc
@EnabledIfSystemProperty(named="database.tests",matches="true")
class BehaviorTest {
    @Autowired JdbcTemplate db;@Autowired BehaviorService behaviors;@Autowired WechatUserService users;@Autowired MockMvc mvc;@Autowired AuthService auth;@Autowired MediaService media;
    @MockitoBean WechatGateway gateway;@MockitoSpyBean BusinessClock clock;
    String visitor,prefix;long article,admin;
    @BeforeEach void setup()throws Exception{
        visitor=UUID.randomUUID().toString();prefix="bv_"+UUID.randomUUID().toString().substring(0,8);when(gateway.exchange(anyString())).thenAnswer(call->prefix+call.getArgument(0));
        db.update("INSERT INTO admin_user(username,password_hash,display_name,created_at,updated_at) VALUES (?,?,'虚拟浏览验收',NOW(),NOW())",prefix,auth.hashPassword("FixtureOnly_12345678"));admin=db.queryForObject("SELECT id FROM admin_user WHERE username=?",Long.class,prefix);
        long asset=Long.parseLong(media.upload(new MockMultipartFile("file","behavior.png","image/png",Files.readAllBytes(Path.of("../tests/fixtures/media/valid.png"))),"RESOURCE_IMAGE",admin).get("id").toString());
        db.update("INSERT INTO article(title,category,summary,cover_asset_id,content,body_asset_ids,author_admin_id,status,published_at,created_at,updated_at) VALUES (?,'NEWS','虚拟行为验收',?,'<p>明确标注的虚拟浏览数据</p>','[]',?,'PUBLISHED',NOW(),NOW(),NOW())",prefix,asset,admin);
        article=db.queryForObject("SELECT id FROM article WHERE title=?",Long.class,prefix);doReturn(LocalDateTime.of(2026,10,18,20,0)).when(clock).now();
    }
    @AfterEach void finish(){db.update("UPDATE article SET status='HIDDEN' WHERE id=?",article);db.update("UPDATE auth_session s JOIN app_user u ON u.id=s.user_id SET s.revoked_at=NOW() WHERE LEFT(u.openid,?)=?",prefix.length(),prefix);db.update("UPDATE app_user SET status='DISABLED',nickname='虚拟浏览验收夹具' WHERE LEFT(openid,?)=?",prefix.length(),prefix);db.update("UPDATE admin_user SET status='DISABLED' WHERE id=?",admin);}
    BehaviorService.Write input(String event){return new BehaviorService.Write(event,"ARTICLE",Long.toString(article),visitor,"VIEW");}
    int count(){return db.queryForObject("SELECT COUNT(*) FROM user_behavior WHERE target_type='ARTICLE' AND target_id=? AND dedupe_key IS NOT NULL",Integer.class,article);}
    @Test void sameEventAndSameMinuteAreIdempotentAndNullReceiptNeverUpgrades(){
        String a=UUID.randomUUID().toString(),b=UUID.randomUUID().toString();assertEquals(true,behaviors.record(input(a),new MockHttpServletRequest()).get("recorded"));assertEquals(false,behaviors.record(input(a),new MockHttpServletRequest()).get("recorded"));assertEquals(false,behaviors.record(input(b),new MockHttpServletRequest()).get("recorded"));
        doReturn(LocalDateTime.of(2026,10,18,20,1)).when(clock).now();assertEquals(false,behaviors.record(input(b),new MockHttpServletRequest()).get("recorded"));assertEquals(true,behaviors.record(input(UUID.randomUUID().toString()),new MockHttpServletRequest()).get("recorded"));assertEquals(2,count());assertEquals(3,db.queryForObject("SELECT COUNT(*) FROM user_behavior WHERE target_type='ARTICLE' AND target_id=?",Integer.class,article));
    }
    @Test void sameEventCannotChangeTargetOrSubject(){
        String event=UUID.randomUUID().toString();behaviors.record(input(event),new MockHttpServletRequest());for(var input:List.of(new BehaviorService.Write(event,"ARTICLE",Long.toString(article),UUID.randomUUID().toString(),"VIEW"),new BehaviorService.Write(event,"SPOT",Long.toString(article),visitor,"VIEW"))){var error=assertThrows(Problem.class,()->behaviors.record(input,new MockHttpServletRequest()));assertEquals("IDEMPOTENCY_CONFLICT",error.code);}assertEquals(1,count());
    }
    @Test void concurrentUniqueEventsInOneMinuteCountExactlyOnce()throws Exception{
        var pool=Executors.newFixedThreadPool(8);var start=new CountDownLatch(1);try{var jobs=new ArrayList<Future<Map<String,Object>>>();for(int i=0;i<8;i++){String event=UUID.randomUUID().toString();jobs.add(pool.submit(()->{start.await();return behaviors.record(input(event),new MockHttpServletRequest());}));}start.countDown();int recorded=0;for(var job:jobs)if(Boolean.TRUE.equals(job.get(20,TimeUnit.SECONDS).get("recorded")))recorded++;assertEquals(1,recorded);assertEquals(1,count());assertEquals(8,db.queryForObject("SELECT COUNT(*) FROM user_behavior WHERE target_type='ARTICLE' AND target_id=?",Integer.class,article));}finally{pool.shutdownNow();}
    }
    @Test void concurrentReplayOfOneEventKeepsOneReceipt()throws Exception{
        var pool=Executors.newFixedThreadPool(4);var start=new CountDownLatch(1);String event=UUID.randomUUID().toString();try{var jobs=new ArrayList<Future<Map<String,Object>>>();for(int i=0;i<4;i++)jobs.add(pool.submit(()->{start.await();return behaviors.record(input(event),new MockHttpServletRequest());}));start.countDown();for(var job:jobs)assertEquals(true,job.get(20,TimeUnit.SECONDS).get("accepted"));assertEquals(1,count());assertEquals(1,db.queryForObject("SELECT COUNT(*) FROM user_behavior WHERE event_id=?",Integer.class,event));}finally{pool.shutdownNow();}
    }
    @Test void loggedUserIgnoresVisitorAndDisabledOrForgedIdentityCannotRecord(){
        var session=users.login("alice");var request=new MockHttpServletRequest();request.addHeader("Authorization","Bearer "+session.get("token"));String event=UUID.randomUUID().toString();behaviors.record(new BehaviorService.Write(event,"ARTICLE",Long.toString(article),"ignored","VIEW"),request);assertNull(db.queryForObject("SELECT visitor_key FROM user_behavior WHERE event_id=?",String.class,event));
        long user=db.queryForObject("SELECT user_id FROM user_behavior WHERE event_id=?",Long.class,event);db.update("UPDATE app_user SET status='DISABLED' WHERE id=?",user);assertEquals(403,assertThrows(Problem.class,()->behaviors.record(input(UUID.randomUUID().toString()),request)).status);var forged=new MockHttpServletRequest();forged.addHeader("Authorization","Bearer forged");assertEquals(401,assertThrows(Problem.class,()->behaviors.record(input(UUID.randomUUID().toString()),forged)).status);assertEquals(1,count());
    }
    @Test void hiddenTargetInvalidUuidAndUnknownFieldsAreRejectedThroughHttp()throws Exception{
        String event=UUID.randomUUID().toString();String body="{\"eventId\":\""+event+"\",\"targetType\":\"ARTICLE\",\"targetId\":\""+article+"\",\"visitorKey\":\""+visitor+"\",\"eventType\":\"VIEW\"}";
        mvc.perform(post("/api/v1/behaviors").contentType(MediaType.APPLICATION_JSON).content(body.replace(event,"not-uuid"))).andExpect(status().isBadRequest());mvc.perform(post("/api/v1/behaviors").contentType(MediaType.APPLICATION_JSON).content(body.replace("\"VIEW\"","\"VIEW\",\"userId\":\"1\""))).andExpect(status().isBadRequest());
        db.update("UPDATE article SET status='HIDDEN' WHERE id=?",article);mvc.perform(post("/api/v1/behaviors").contentType(MediaType.APPLICATION_JSON).content(body)).andExpect(status().isNotFound());assertEquals(0,count());
    }
}
