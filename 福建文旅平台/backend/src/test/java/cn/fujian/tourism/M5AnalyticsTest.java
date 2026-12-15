package cn.fujian.tourism;

import cn.fujian.tourism.auth.AuthService;
import cn.fujian.tourism.behavior.BehaviorService;
import cn.fujian.tourism.common.*;
import cn.fujian.tourism.recommendation.RecommendationService;
import cn.fujian.tourism.stats.StatsService;
import java.time.*;
import java.util.*;
import org.junit.jupiter.api.*;
import org.junit.jupiter.api.condition.EnabledIfSystemProperty;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.mock.web.MockHttpServletRequest;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.transaction.annotation.Transactional;
import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.Mockito.*;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.*;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.*;

/** 固定时刻、真实MySQL、逐项复算T33–35；每例事务回滚，只在隔离库运行。 */
@SpringBootTest(properties={"app.media-cleanup-enabled=false","app.order-expiry-enabled=false"})
@AutoConfigureMockMvc
@EnabledIfSystemProperty(named="database.tests",matches="true")
@Transactional
class M5AnalyticsTest {
    @Autowired JdbcTemplate db;@Autowired RecommendationService recommendations;@Autowired StatsService stats;
    @Autowired BehaviorService behaviors;@Autowired AuthService auth;@Autowired Audit audit;@Autowired MockMvc mvc;
    @MockitoBean BusinessClock clock;
    final LocalDateTime time=LocalDateTime.of(2080,4,1,12,0);
    long admin,user,other,cover,category,a,b,c,hidden,tagA,tagB;
    String token,adminToken,prefix;
    @BeforeEach void setup(){
        when(clock.now()).thenReturn(time);prefix="m5a_"+UUID.randomUUID().toString().substring(0,8);
        // 只在测试事务中隐藏其他用例遗留的隔离夹具，结束回滚，确保精确的候选快照。
        db.update("UPDATE scenic_spot SET status='HIDDEN'");
        db.update("INSERT INTO admin_user(username,password_hash,display_name,created_at,updated_at) VALUES (?,?,'统计隔离管理员',NOW(),NOW())",prefix,auth.hashPassword("FixtureOnly_12345678"));
        admin=db.queryForObject("SELECT id FROM admin_user WHERE username=?",Long.class,prefix);
        db.update("INSERT INTO file_asset(owner_type,owner_admin_id,purpose,storage_key,original_name,mime_type,size_bytes,sha256,status,created_at,updated_at) VALUES ('ADMIN',?,'RESOURCE_IMAGE',?,'isolated.png','image/png',1,REPEAT('0',64),'ACTIVE',NOW(),NOW())",admin,prefix+".png");
        cover=db.queryForObject("SELECT id FROM file_asset WHERE storage_key=?",Long.class,prefix+".png");
        category=db.queryForObject("SELECT id FROM scenic_category ORDER BY id LIMIT 1",Long.class);
        for(String suffix:List.of("a","b"))db.update("INSERT INTO app_user(openid,created_at,updated_at) VALUES (?,?,?)",prefix+suffix,time.minusDays(1),time);
        user=db.queryForObject("SELECT id FROM app_user WHERE openid=?",Long.class,prefix+"a");other=db.queryForObject("SELECT id FROM app_user WHERE openid=?",Long.class,prefix+"b");
        a=spot("A",true);b=spot("B",true);c=spot("无标签",true);hidden=spot("已下架",false);
        for(String suffix:List.of("a","b"))db.update("INSERT INTO resource_tag(name,created_at,updated_at) VALUES (?,NOW(),NOW())",prefix+suffix);
        tagA=db.queryForObject("SELECT id FROM resource_tag WHERE name=?",Long.class,prefix+"a");tagB=db.queryForObject("SELECT id FROM resource_tag WHERE name=?",Long.class,prefix+"b");
        tag(a,tagA);tag(b,tagB);tag(hidden,tagA);
        token=UUID.randomUUID().toString();adminToken=UUID.randomUUID().toString();
        db.update("INSERT INTO auth_session(token_hash,subject_type,user_id,expires_at,created_at,updated_at) VALUES (?,'USER',?,DATE_ADD(NOW(),INTERVAL 1 DAY),NOW(),NOW())",AuthService.sha(token.getBytes(java.nio.charset.StandardCharsets.UTF_8)),user);
        db.update("INSERT INTO auth_session(token_hash,subject_type,admin_id,expires_at,created_at,updated_at) VALUES (?,'ADMIN',?,DATE_ADD(NOW(),INTERVAL 1 DAY),NOW(),NOW())",AuthService.sha(adminToken.getBytes(java.nio.charset.StandardCharsets.UTF_8)),admin);
    }
    long spot(String name,boolean published){db.update("INSERT INTO scenic_spot(category_id,name,city,address,latitude,longitude,summary,description,open_hours,cover_asset_id,gallery_asset_ids,status,created_at,updated_at) VALUES (?,?,'福州','隔离夹具',26,119,'隔离夹具','隔离夹具','隔离夹具',?,'[]',?,NOW(),NOW())",category,prefix+name,cover,published?"PUBLISHED":"HIDDEN");return db.queryForObject("SELECT id FROM scenic_spot WHERE name=?",Long.class,prefix+name);}
    void tag(long spot,long tag){db.update("INSERT INTO scenic_tag(scenic_id,tag_id,created_at,updated_at) VALUES (?,?,NOW(),NOW())",spot,tag);}
    void view(Long subject,long spot,LocalDateTime at,boolean counted){db.update("INSERT INTO user_behavior(event_id,user_id,visitor_key,target_type,target_id,dedupe_key,created_at) VALUES (?,?,?,'SPOT',?,?,?)",UUID.randomUUID().toString(),subject,subject==null?UUID.randomUUID().toString():null,spot,counted?UUID.randomUUID().toString():null,at);}
    void favorite(long spot){db.update("INSERT INTO scenic_favorite(user_id,scenic_id,created_at,updated_at) VALUES (?,?,?,?)",user,spot,time.minusYears(1),time.minusYears(1));}
    Map<String,Object> item(List<Map<String,Object>> rows,long spot){return rows.stream().filter(r->((Map<?,?>)r.get("spot")).get("id").equals(Long.toString(spot))).findFirst().orElseThrow();}
    double score(Map<String,Object> row){return ((Number)row.get("score")).doubleValue();}
    List<?> ranking(List<Map<String,Object>> rows){return rows.stream().map(r->List.of(((Map<?,?>)r.get("spot")).get("id"),r.get("reasonCode"),r.get("score"))).toList();}

    @Test void coldStartAndZeroHeatHaveStableDiscoveryAndPublishedOnly(){
        var rows=recommendations.recommend(null,20);assertEquals(3,rows.size());assertEquals(Long.toString(a),((Map<?,?>)rows.get(0).get("spot")).get("id"));
        for(var row:rows){assertEquals("DISCOVERY",row.get("reasonCode"));assertEquals(0d,score(row));}assertEquals(ranking(rows),ranking(recommendations.recommend(null,20)));
        assertThrows(Problem.class,()->recommendations.recommend(null,0));assertThrows(Problem.class,()->recommendations.recommend(null,21));
    }
    @Test void viewingFavoriteAndCancellationChangeExplainableScores(){
        view(user,a,time.minusHours(1),true);var viewed=recommendations.recommend(user,10);
        assertEquals(1d,score(item(viewed,a)),1e-12);assertEquals("TAG_PREFERENCE",item(viewed,a).get("reasonCode"));assertEquals("DISCOVERY",item(viewed,b).get("reasonCode"));
        favorite(b);var saved=recommendations.recommend(user,10);double expected=.7*.2+.3*Math.log(2)/(2*Math.log(2));assertEquals(expected,score(item(saved,a)),1e-12);assertEquals(1d,score(item(saved,b)),1e-12);assertEquals("FAVORITE_RELATED",item(saved,b).get("reasonCode"));
        db.update("DELETE FROM scenic_favorite WHERE user_id=?",user);assertEquals(ranking(viewed),ranking(recommendations.recommend(user,10)));
    }
    @Test void thirtyDayHalfOpenWindowAndDailyCapExcludeNullReceipts(){
        // A同日8次只计偏好5；B为边界恰好在窗口内的1次及次日5次，共6。
        for(int i=0;i<8;i++)view(user,a,time.minusHours(2).plusMinutes(i),true);
        view(user,b,time.minusDays(30),true);for(int i=0;i<5;i++)view(user,b,time.minusDays(1).plusMinutes(i),true);
        view(user,b,time.minusDays(30).minusSeconds(1),true);view(user,b,time,true);view(user,b,time.minusMinutes(1),false);
        var rows=recommendations.recommend(user,10);double ha=Math.log1p(8),hb=Math.log1p(6);
        assertEquals(.7*5d/6+.3,score(item(rows,a)),1e-12);assertEquals(.7+.3*hb/ha,score(item(rows,b)),1e-12);
    }
    @Test void multiTagWeightsAreSharedAndDisabledTagsDoNotContribute(){
        tag(a,tagB);view(user,a,time.minusHours(1),true);view(user,b,time.minusHours(2),true);
        var rows=recommendations.recommend(user,10);assertEquals(.7*(1d/1.5)+.3,score(item(rows,a)),1e-12);
        db.update("UPDATE resource_tag SET status='DISABLED' WHERE id=?",tagB);rows=recommendations.recommend(user,10);
        assertEquals("TAG_PREFERENCE",item(rows,a).get("reasonCode"));assertEquals("HOT",item(rows,b).get("reasonCode"));assertEquals(.3,score(item(rows,b)),1e-12);
    }
    @Test void anonymousHeatDoesNotCreatePersonalPreferenceAndHiddenSourceStillContributes(){
        view(null,c,time.minusMinutes(1),true);favorite(hidden);var rows=recommendations.recommend(user,10);
        assertEquals("FAVORITE_RELATED",item(rows,a).get("reasonCode"));assertEquals(.7,score(item(rows,a)),1e-12);assertEquals("HOT",item(rows,c).get("reasonCode"));assertEquals(.3,score(item(rows,c)),1e-12);
        assertEquals("HOT",item(recommendations.recommend(null,10),c).get("reasonCode"));
    }
    @Test void noteViewsReuseEventReceiptAndMinuteDedupe(){
        db.update("INSERT INTO travel_note(user_id,title,content,status,created_at,updated_at) VALUES (?,'隔离游记','隔离游记正文','PUBLISHED',NOW(),NOW())",user);
        long note=db.queryForObject("SELECT MAX(id) FROM travel_note",Long.class);String visitor=UUID.randomUUID().toString(),event=UUID.randomUUID().toString(),second=UUID.randomUUID().toString();
        var request=new MockHttpServletRequest();var first=new BehaviorService.Write(event,"NOTE",Long.toString(note),visitor,"VIEW");var suppressed=new BehaviorService.Write(second,"NOTE",Long.toString(note),visitor,"VIEW");
        assertEquals(true,behaviors.record(first,request).get("recorded"));assertEquals(false,behaviors.record(suppressed,request).get("recorded"));when(clock.now()).thenReturn(time.plusMinutes(1));assertEquals(false,behaviors.record(suppressed,request).get("recorded"));
        assertEquals("IDEMPOTENCY_CONFLICT",assertThrows(Problem.class,()->behaviors.record(new BehaviorService.Write(event,"SPOT",Long.toString(a),visitor,"VIEW"),request)).code);
        db.update("UPDATE travel_note SET status='HIDDEN' WHERE id=?",note);assertEquals(404,assertThrows(Problem.class,()->behaviors.record(new BehaviorService.Write(UUID.randomUUID().toString(),"NOTE",Long.toString(note),visitor,"VIEW"),request)).status);
        assertEquals(1,db.queryForObject("SELECT COUNT(*) FROM user_behavior WHERE target_type='NOTE' AND target_id=? AND dedupe_key IS NOT NULL",Integer.class,note));
    }
    @Test void userDailyIgnoresAnonymousAndNullReceiptAndFillsEmptyDays(){
        view(user,a,time.minusHours(1),true);view(user,b,time.minusHours(2),true);view(other,b,time.minusHours(2),false);view(null,c,time.minusHours(1),true);
        var daily=stats.users("2080-03-30","2080-04-02");assertEquals(4,daily.size());assertEquals(0L,daily.get(0).get("activeUserCount"));assertEquals(1L,daily.get(2).get("activeUserCount"));assertEquals(2L,daily.get(1).get("newUserCount"));assertEquals(0L,daily.get(3).get("activeUserCount"));
    }
    void order(String suffix,String status,long amount,LocalDateTime created,LocalDateTime confirmed){
        db.update("INSERT INTO ticket_product(scenic_id,name,booking_notice,status,created_at,updated_at) VALUES (? ,?,'隔离验收','ENABLED',NOW(),NOW())",a,prefix+suffix);
        long product=db.queryForObject("SELECT id FROM ticket_product WHERE name=?",Long.class,prefix+suffix);
        db.update("INSERT INTO booking_order(order_no,user_id,client_request_id,request_hash,order_type,ticket_product_id,use_date,quantity,amount_cents,product_snapshot,contact_name,contact_phone_cipher,phone_key_version,contact_phone_last4,status,expires_at,cancel_deadline,created_at,updated_at,confirmed_at) VALUES (?,?,?,?, 'TICKET',?,'2080-04-10',1,?,'{}','隔离联系人',X'00','v1','1234',?,'2080-04-10','2080-04-10',?,?,?)",prefix+suffix,user,UUID.randomUUID().toString(),"0".repeat(64),product,amount,status,created,created,confirmed);
    }
    @Test void amountsUseConfirmationDateAndKeepCancelledConfirmationHistory(){
        order("cancelled","CANCELLED",10000,time.minusDays(3),time.minusDays(1));order("complete","COMPLETED",20000,time.minusDays(1),time.minusDays(1));order("pending","PENDING_PAYMENT",5000,time.minusDays(1),null);
        var report=stats.overview("2080-03-31","2080-04-01");assertEquals("DEMO",report.get("paymentMode"));assertEquals(2L,report.get("createdOrderCount"));assertEquals(2L,report.get("confirmedOrderCount"));assertEquals(30000L,report.get("confirmedAmountCents"));assertEquals(20000L,report.get("currentValidAmountCents"));
        var rates=(Map<?,?>)report.get("rates");
        assertEquals(Map.of("numerator",0L,"denominator",2L),rates.get("refund"));
        assertEquals(Map.of("numerator",0L,"denominator",0L),rates.get("ticket"));
        var onUseDay=stats.overview("2080-04-10","2080-04-10");
        assertEquals(Map.of("numerator",1L,"denominator",1L),((Map<?,?>)onUseDay.get("rates")).get("ticket"));
        assertEquals(((List<?>)report.get("inventoryAlerts")).size(),((Map<?,?>)report.get("tasks")).get("inventory"));
        var daily=stats.orders("2080-03-31","2080-04-01","TICKET");assertEquals(2L,daily.get(0).get("createdCount"));assertEquals(30000L,daily.get(0).get("confirmedAmountCents"));assertEquals(0L,daily.get(1).get("confirmedAmountCents"));assertEquals(0L,stats.orders("2080-03-31","2080-04-01","HOTEL").get(0).get("createdCount"));
    }
    @Test void heatIsRecomputableWithWindowAndOnlyPublicCandidates(){
        view(user,a,time.minusDays(30),true);view(user,a,time,false);view(user,a,time,true);view(null,a,time.minusDays(31),true);favorite(b);favorite(hidden);
        var heat=stats.hot(30,20);assertEquals(3,heat.size());assertEquals(Long.toString(b),heat.get(0).get("spotId"));assertEquals(1L,heat.get(0).get("favoriteCount"));assertEquals(2*Math.log(2),((Number)heat.get(0).get("heatScore")).doubleValue(),1e-12);assertEquals(1L,heat.get(1).get("viewCount"));
    }
    @Test void logsFilterPageAndHideSensitiveSummaryFields(){
        org.slf4j.MDC.put("requestId",prefix);try{for(int i=0;i<12;i++)audit.write(admin,"NOTE_REVIEW","TRAVEL_NOTE",Long.toString(i),Map.of("status","PENDING","password","credential-must-not-escape"),Map.of("status","PUBLISHED","token","token-must-not-escape","contactPhone","13800001234"),"联系13800001234");}finally{org.slf4j.MDC.remove("requestId");}
        var page=stats.logs(2,10,Long.toString(admin),"NOTE_REVIEW","TRAVEL_NOTE","","");assertEquals(12L,page.get("total"));var rows=(List<?>)page.get("items");assertEquals(2,rows.size());String output=page.toString();assertFalse(output.contains("must-not-escape"));assertFalse(output.contains("13800001234"));assertTrue(output.contains("138****1234"));assertTrue(output.contains(prefix));assertEquals(0L,stats.logs(1,10,Long.toString(admin),"NOTE_HIDE","","","").get("total"));
    }
    @Test void datesTypesAndPaginationAreValidated(){
        for(String[] range:List.of(new String[]{"2080-02-30","2080-03-01"},new String[]{"2080-04-02","2080-04-01"},new String[]{"2080-01-01","2081-01-01"},new String[]{"","2080-04-01"}))assertThrows(Problem.class,()->stats.overview(range[0],range[1]));
        assertEquals(366,stats.users("2080-01-01","2080-12-31").size());assertThrows(Problem.class,()->stats.orders("2080-04-01","2080-04-01","OTHER"));assertThrows(Problem.class,()->stats.hot(91,10));assertThrows(Problem.class,()->stats.logs(0,10,"","","","",""));assertThrows(Problem.class,()->stats.logs(1,10,"","';DROP","","",""));
    }
    @Test void adminRoutesRejectAnonymousAndUserAndOptionalIdentityIsValidated()throws Exception{
        for(String path:List.of("/admin/stats/overview?startDate=2080-04-01&endDate=2080-04-01","/admin/stats/orders?startDate=2080-04-01&endDate=2080-04-01","/admin/stats/users?startDate=2080-04-01&endDate=2080-04-01","/admin/stats/hot-spots","/admin/operation-logs")){
            mvc.perform(get("/api/v1"+path)).andExpect(status().isUnauthorized());mvc.perform(get("/api/v1"+path).header("Authorization","Bearer "+token)).andExpect(status().isForbidden());mvc.perform(get("/api/v1"+path).header("Authorization","Bearer "+adminToken)).andExpect(status().isOk());
        }
        mvc.perform(get("/api/v1/recommendations?limit=21")).andExpect(status().isBadRequest());mvc.perform(get("/api/v1/recommendations").header("Authorization","Bearer bad-token")).andExpect(status().isUnauthorized());
        db.update("UPDATE app_user SET status='DISABLED' WHERE id=?",user);mvc.perform(get("/api/v1/recommendations").header("Authorization","Bearer "+token)).andExpect(status().isForbidden());
    }
}
