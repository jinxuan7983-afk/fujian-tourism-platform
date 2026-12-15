package cn.fujian.tourism;

import cn.fujian.tourism.auth.AuthService;
import cn.fujian.tourism.booking.*;
import cn.fujian.tourism.common.*;
import com.fasterxml.jackson.databind.*;
import java.nio.charset.StandardCharsets;
import java.time.*;
import java.util.*;
import java.util.concurrent.*;
import java.util.concurrent.atomic.AtomicInteger;
import org.junit.jupiter.api.*;
import org.junit.jupiter.api.condition.EnabledIfSystemProperty;
import org.slf4j.MDC;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.dao.CannotAcquireLockException;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.mock.web.MockHttpServletRequest;
import org.springframework.test.context.bean.override.mockito.MockitoSpyBean;
import org.springframework.test.web.servlet.*;
import org.springframework.transaction.support.TransactionTemplate;
import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.*;

// 固定密钥只用于本类短生命周期夹具；不会写入实际启动配置，所有夹具在测试后删除。
@SpringBootTest(properties={"app.order-expiry-enabled=false","app.media-cleanup-enabled=false","app.demo-payment-enabled=true","app.order-phone-key=AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA="})
@AutoConfigureMockMvc
@EnabledIfSystemProperty(named="database.tests",matches="true")
class M2BookingTest {
    @Autowired JdbcTemplate db;@Autowired AuthService auth;@Autowired TicketService tickets;@Autowired OrderService orders;@Autowired BookingTransactions transactions;@Autowired MockMvc mvc;@Autowired ObjectMapper json;@Autowired TransactionTemplate baseTx;@Autowired PhoneCipher phones;
    @MockitoSpyBean BusinessClock clock;@MockitoSpyBean OrderJournal journal;@MockitoSpyBean Audit audit;
    @Autowired @org.springframework.beans.factory.annotation.Qualifier("requestMappingHandlerMapping") org.springframework.web.servlet.mvc.method.annotation.RequestMappingHandlerMapping mappings;
    String prefix,adminToken;long admin,scenic,asset,category,product;LocalDateTime now;LocalDate date;
    final List<Long> users=new ArrayList<>();final List<String> tokens=new ArrayList<>();Map<String,Object> user;
    @BeforeEach void setup(){
        prefix="m2_"+UUID.randomUUID().toString().substring(0,12);MDC.put("requestId",prefix);now=Api.now().withNano(0);date=now.toLocalDate().plusDays(2);doReturn(now).when(clock).now();
        db.update("INSERT INTO admin_user(username,password_hash,display_name,created_at,updated_at) VALUES (?,?,'M2事务夹具',NOW(),NOW())",prefix,auth.hashPassword("FixtureOnly_12345678"));admin=db.queryForObject("SELECT id FROM admin_user WHERE username=?",Long.class,prefix);adminToken=auth.login(prefix,"FixtureOnly_12345678").get("token").toString();
        db.update("INSERT INTO file_asset(owner_type,owner_admin_id,purpose,storage_key,original_name,mime_type,size_bytes,sha256,status,created_at,updated_at) VALUES ('ADMIN',?,'RESOURCE_IMAGE',?,'fixture.png','image/png',1,?,'ACTIVE',NOW(),NOW())",admin,prefix,"0".repeat(64));asset=db.queryForObject("SELECT id FROM file_asset WHERE storage_key=?",Long.class,prefix);
        db.update("INSERT INTO scenic_category(name,sort_order,created_at,updated_at) VALUES (?,0,NOW(),NOW())",prefix);category=db.queryForObject("SELECT id FROM scenic_category WHERE name=?",Long.class,prefix);
        db.update("INSERT INTO scenic_spot(category_id,name,city,address,latitude,longitude,summary,description,open_hours,cover_asset_id,gallery_asset_ids,status,created_at,updated_at) VALUES (?,?,'福州','M2虚拟测试地点',26,119,'明确标注的功能夹具','测试内容','测试说明',?,'[]','PUBLISHED',NOW(),NOW())",category,prefix,asset);scenic=db.queryForObject("SELECT id FROM scenic_spot WHERE name=?",Long.class,prefix);
        product=Long.parseLong(tickets.save(null,new TicketService.TicketWrite(Long.toString(scenic),"演示成人票","仅测试，不用于真实出行","ENABLED",null),admin).get("id").toString());
        tickets.writeCalendar(product,new TicketService.CalendarWrite(List.of(new TicketService.DayWrite(date,1200L,20,"OPEN",null))),admin);user=addUser();
    }
    Map<String,Object> addUser(){String open=prefix+"_"+users.size();db.update("INSERT INTO app_user(openid,nickname,created_at,updated_at) VALUES (?,? ,NOW(),NOW())",open,"M2虚拟用户");long id=db.queryForObject("SELECT id FROM app_user WHERE openid=?",Long.class,open);users.add(id);String token=auth.userSession(id,Map.of("id",Long.toString(id))).get("token").toString();tokens.add(token);var request=new MockHttpServletRequest();request.addHeader("Authorization","Bearer "+token);return auth.user(request);}
    @AfterEach void cleanup(){
        reset(journal,audit);for(long id:users){db.update("DELETE FROM order_event WHERE order_id IN (SELECT id FROM booking_order WHERE user_id=?)",id);db.update("DELETE FROM order_inventory WHERE order_id IN (SELECT id FROM booking_order WHERE user_id=?)",id);db.update("DELETE FROM booking_order WHERE user_id=?",id);db.update("DELETE FROM auth_session WHERE user_id=?",id);db.update("DELETE FROM app_user WHERE id=?",id);}users.clear();tokens.clear();
        db.update("DELETE FROM ticket_inventory WHERE ticket_product_id IN (SELECT id FROM ticket_product WHERE scenic_id=?)",scenic);db.update("DELETE FROM ticket_product WHERE scenic_id=?",scenic);db.update("DELETE FROM scenic_spot WHERE id=?",scenic);db.update("DELETE FROM scenic_category WHERE id=?",category);db.update("DELETE FROM file_asset WHERE id=?",asset);db.update("DELETE FROM operation_log WHERE admin_id=?",admin);db.update("DELETE FROM auth_session WHERE admin_id=?",admin);db.update("DELETE FROM admin_user WHERE id=?",admin);MDC.remove("requestId");
    }
    OrderService.OrderCreate input(String request,int quantity,long amount,LocalDate useDate){return new OrderService.OrderCreate(request,"TICKET",Long.toString(product),useDate,null,null,null,quantity," 测试联系人 ","13800001234",amount);}
    OrderService.OrderCreate input(){return input(UUID.randomUUID().toString(),2,2400,date);}
    String create(){return orders.create(input(),user).orderNo();}
    Map<String,Object> raw(String number){return db.queryForMap("SELECT * FROM booking_order WHERE order_no=?",number);}
    long count(String sql,Object... args){return db.queryForObject(sql,Long.class,args);}
    void state(String no,String expected){assertEquals(expected,raw(no).get("status"));}
    void stock(long held,long sold){var row=db.queryForMap("SELECT * FROM ticket_inventory WHERE ticket_product_id=? AND use_date=?",product,date);assertEquals(held,((Number)row.get("held_count")).longValue());assertEquals(sold,((Number)row.get("sold_count")).longValue());}
    void code(String code,Runnable action){var error=assertThrows(Problem.class,action::run);assertEquals(code,error.code);}
    JsonNode call(String method,String path,Object body,String token,int expected)throws Exception{var request=org.springframework.test.web.servlet.request.MockMvcRequestBuilders.request(org.springframework.http.HttpMethod.valueOf(method),path);if(token!=null)request.header("Authorization","Bearer "+token);if(body!=null)request.contentType(MediaType.APPLICATION_JSON).content(json.writeValueAsBytes(body));var response=mvc.perform(request).andReturn().getResponse();assertEquals(expected,response.getStatus(),response.getContentAsString(StandardCharsets.UTF_8));return json.readTree(response.getContentAsByteArray());}

    @Autowired cn.fujian.tourism.catalog.CatalogService catalog;
    @Autowired cn.fujian.tourism.stats.StatsService stats;
    @Test void publicOfferExcludesTodayClosedAndSoldOutAndAdminSearchUsesServiceDay(){
        String id=Long.toString(scenic);
        assertEquals(1200L,catalog.detail(id,null).get("startingPriceCents"));
        assertEquals(date.toString(),catalog.detail(id,null).get("nextBookableDate"));
        String no=create();
        String code=no.substring(no.length()-10).toUpperCase(java.util.Locale.ROOT);
        var hit=orders.list(null,1,10,"","",code,"",null,null,"","",date,"START");
        assertEquals(1L,hit.get("total"));
        assertEquals(0L,orders.list(null,1,10,"","",no,"",null,null,"","",date.plusDays(1),"START").get("total"));
        db.update("UPDATE ticket_inventory SET total_count=held_count WHERE ticket_product_id=?",product);
        assertEquals("SOLD_OUT",catalog.detail(id,null).get("ticketAvailability"));
        db.update("UPDATE ticket_inventory SET sale_status='CLOSED' WHERE ticket_product_id=?",product);
        var closed=catalog.detail(id,null);
        assertEquals("UNAVAILABLE",closed.get("ticketAvailability"));
        assertNull(closed.get("startingPriceCents"));
        var report=stats.overview(date.toString(),date.toString());
        assertTrue(report.containsKey("refundedAmountCents"));
        assertTrue(report.get("inventoryAlerts").toString().contains(prefix));
    }
    @Test void orderSearchUsesLiteralSnapshotsAndOwnerScopedCounts()throws Exception{
        String pending=create(),paid=create(),refund=create();
        long owner=AuthService.id(user);
        orders.act(paid,owner,null,"DEMO_PAY",null);
        orders.act(refund,owner,null,"DEMO_PAY",null);
        orders.act(refund,owner,null,"CANCEL","取消申请");
        orders.requestRefund(refund,owner,"变更行程",0);
        assertEquals(Long.toString(product),orders.detail(paid,owner).get("ticketProductId"));
        String query="/api/v1/me/orders?includeCounts=true&size=1&keyword=";
        var hit=call("GET",query+paid.toUpperCase(Locale.ROOT),null,tokens.get(0),200).path("data");
        assertEquals(1,hit.path("total").asInt());
        assertEquals(paid,hit.path("items").get(0).path("orderNo").asText());
        assertEquals(1,hit.path("counts").path("pendingPayment").asInt());
        assertEquals(1,hit.path("counts").path("pendingTicket").asInt());
        assertEquals(1,hit.path("counts").path("pendingRefund").asInt());
        assertEquals(0,hit.path("counts").path("pendingHotel").asInt(-1));
        assertEquals(3,call("GET",query+"成人票",null,tokens.get(0),200).path("data").path("total").asInt());
        assertEquals(0,call("GET",query+"%",null,tokens.get(0),200).path("data").path("total").asInt());
        assertEquals(0,call("GET",query+"测试联系人",null,tokens.get(0),200).path("data").path("total").asInt());
        addUser();
        var other=call("GET",query+pending,null,tokens.get(1),200).path("data");
        assertEquals(0,other.path("total").asInt());
        assertEquals(0,other.path("counts").path("pendingTicket").asInt(-1));
        call("GET",query+"a".repeat(65),null,tokens.get(0),400);
    }

    @Test void transactionUsesReadCommittedAndRollsBackRealJdbc(){transactions.run(()->{assertEquals(0,count("SELECT @@autocommit"));assertEquals("READ-COMMITTED",db.queryForObject("SELECT @@transaction_isolation",String.class));return null;});assertEquals("REPEATABLE-READ",db.queryForObject("SELECT @@transaction_isolation",String.class));assertThrows(IllegalStateException.class,()->transactions.run(()->{db.update("UPDATE ticket_inventory SET held_count=3 WHERE ticket_product_id=?",product);throw new IllegalStateException("rollback");}));stock(0,0);}
    @Test void calendarBatchConflictsAndStockFloorRollbackEverything(){
        String paid=create();orders.act(paid,AuthService.id(user),null,"DEMO_PAY",null);create();var current=db.queryForMap("SELECT * FROM ticket_inventory WHERE ticket_product_id=?",product);int version=((Number)current.get("version")).intValue();
        code("STATE_CONFLICT",()->tickets.writeCalendar(product,new TicketService.CalendarWrite(List.of(new TicketService.DayWrite(date,1500L,3,"OPEN",version))),admin));stock(2,2);
        code("VERSION_CONFLICT",()->tickets.writeCalendar(product,new TicketService.CalendarWrite(List.of(new TicketService.DayWrite(date.plusDays(1),1800L,9,"OPEN",null),new TicketService.DayWrite(date,1800L,20,"OPEN",version-1))),admin));assertEquals(1,count("SELECT COUNT(*) FROM ticket_inventory WHERE ticket_product_id=?",product));
        tickets.writeCalendar(product,new TicketService.CalendarWrite(List.of(new TicketService.DayWrite(date,1500L,20,"CLOSED",version))),admin);stock(2,2);assertFalse((Boolean)tickets.calendar(product,date,date,false).get(0).get("bookable"));
    }
    @Test void calendarsHaveUnconfiguredDatesAndEnforceWindowAndDuplicateDates(){
        var missing=tickets.calendar(product,date.plusDays(1),date.plusDays(1),false).get(0);assertNull(missing.get("priceCents"));assertEquals("UNCONFIGURED",missing.get("saleStatus"));assertEquals(0L,missing.get("availableCount"));assertEquals(false,missing.get("bookable"));
        code("INVALID_ARGUMENT",()->tickets.calendar(product,now.toLocalDate(),now.toLocalDate().plusDays(90),false));
        code("INVALID_ARGUMENT",()->tickets.writeCalendar(product,new TicketService.CalendarWrite(List.of(new TicketService.DayWrite(date.plusDays(1),0L,1,"OPEN",null),new TicketService.DayWrite(date.plusDays(1),0L,1,"OPEN",null))),admin));
        code("INVALID_ARGUMENT",()->tickets.writeCalendar(product,new TicketService.CalendarWrite(List.of(new TicketService.DayWrite(now.toLocalDate().minusDays(1),0L,1,"OPEN",null))),admin));
    }
    @Test void createWritesOneSnapshotEncryptedPhoneLineAndEvent(){String no=create();var row=raw(no);assertEquals(2400,((Number)row.get("amount_cents")).longValue());assertNotEquals("13800001234",new String((byte[])row.get("contact_phone_cipher"),StandardCharsets.UTF_8));stock(2,0);assertEquals(1,count("SELECT COUNT(*) FROM order_event WHERE order_id=? AND action='CREATE'",row.get("id")));assertEquals(1,count("SELECT COUNT(*) FROM order_inventory WHERE order_id=? AND state='HELD'",row.get("id")));var detail=orders.detail(no,AuthService.id(user));assertEquals("13800001234",detail.get("contactPhone"));assertEquals("测试联系人",detail.get("contactName"));assertEquals("DEMO",detail.get("paymentMode"));assertEquals(now.plusMinutes(15).toString()+"+08:00",detail.get("expiresAt"));}
    @Test void phoneCipherUsesRandomNoncesAndBindsOrderAndOwner(){var a=phones.encrypt("13800001234","one",1);var b=phones.encrypt("13800001234","one",1);assertFalse(Arrays.equals(a,b));assertEquals("13800001234",phones.decrypt(a,"v1","one",1));assertThrows(IllegalStateException.class,()->phones.decrypt(a,"v1","two",1));assertThrows(IllegalStateException.class,()->phones.decrypt(a,"v1","one",2));a[a.length-1]^=1;assertThrows(IllegalStateException.class,()->phones.decrypt(a,"v1","one",1));}
    @Test void sameKeyReplaysAfterResponseLossAndTerminalStateDifferentPayloadConflicts(){var in=input();var created=orders.create(in,user);var repeated=orders.create(in,user);assertTrue(created.created());assertFalse(repeated.created());assertEquals(created.orderNo(),repeated.orderNo());stock(2,0);code("IDEMPOTENCY_CONFLICT",()->orders.create(input(in.clientRequestId(),1,1200,date),user));orders.act(created.orderNo(),AuthService.id(user),null,"CANCEL",null);assertEquals(created.orderNo(),orders.create(in,user).orderNo());stock(0,0);}
    @Test void priceAndUnavailableDateHaveNoPartialOrderOrConsumedKey(){var request=UUID.randomUUID().toString();code("PRICE_CHANGED",()->orders.create(input(request,2,2000,date),user));code("STOCK_INSUFFICIENT",()->orders.create(input(request,2,2400,date.plusDays(1)),user));assertEquals(0,count("SELECT COUNT(*) FROM booking_order WHERE user_id=?",AuthService.id(user)));stock(0,0);assertTrue(orders.create(input(request,2,2400,date),user).created());}
    @Test void oneHundredUsersContendForTenTicketsAtOneBarrier()throws Exception{
        db.update("UPDATE ticket_inventory SET total_count=10 WHERE ticket_product_id=?",product);var identities=new ArrayList<Map<String,Object>>();identities.add(user);for(int i=1;i<100;i++)identities.add(addUser());var ready=new CountDownLatch(100);var start=new CountDownLatch(1);var pool=Executors.newFixedThreadPool(100);var futures=new ArrayList<Future<String>>();
        try{for(var identity:identities)futures.add(pool.submit(()->{ready.countDown();if(!start.await(10,TimeUnit.SECONDS))throw new IllegalStateException("barrier timeout");try{orders.create(input(UUID.randomUUID().toString(),1,1200,date),identity);return "CREATED";}catch(Problem p){return p.code;}}));assertTrue(ready.await(10,TimeUnit.SECONDS));start.countDown();var results=new ArrayList<String>();for(var future:futures)results.add(future.get(30,TimeUnit.SECONDS));assertEquals(10,Collections.frequency(results,"CREATED"));assertEquals(90,Collections.frequency(results,"STOCK_INSUFFICIENT"));assertEquals(100,results.size());stock(10,0);assertEquals(10,count("SELECT COUNT(*) FROM booking_order WHERE ticket_product_id=?",product));assertEquals(10,count("SELECT SUM(i.quantity) FROM order_inventory i JOIN booking_order o ON o.id=i.order_id WHERE o.ticket_product_id=?",product));}finally{start.countDown();pool.shutdownNow();pool.awaitTermination(10,TimeUnit.SECONDS);}
    }
    @Test void concurrentSameKeyAndDifferentDatesHaveOneWinner()throws Exception{
        tickets.writeCalendar(product,new TicketService.CalendarWrite(List.of(new TicketService.DayWrite(date.plusDays(1),1200L,20,"OPEN",null))),admin);String request=UUID.randomUUID().toString();var start=new CountDownLatch(1);var pool=Executors.newFixedThreadPool(8);var futures=new ArrayList<Future<String>>();try{for(int i=0;i<8;i++){final LocalDate d=i%2==0?date:date.plusDays(1);futures.add(pool.submit(()->{start.await();try{return orders.create(input(request,1,1200,d),user).orderNo();}catch(Problem p){return p.code;}}));}start.countDown();var successes=new HashSet<String>();int conflicts=0;for(var f:futures){String r=f.get(20,TimeUnit.SECONDS);if(r.equals("IDEMPOTENCY_CONFLICT"))conflicts++;else successes.add(r);}assertEquals(1,successes.size());assertEquals(4,conflicts);assertEquals(1,count("SELECT SUM(held_count) FROM ticket_inventory WHERE ticket_product_id=?",product));}finally{pool.shutdownNow();}}
    @Test void payAndCancelReplaysChangeCountersAndEventsOnlyOnce(){String no=create();orders.act(no,AuthService.id(user),null,"DEMO_PAY",null);orders.act(no,AuthService.id(user),null,"DEMO_PAY",null);stock(0,2);state(no,"CONFIRMED");orders.act(no,AuthService.id(user),null,"CANCEL",null);orders.act(no,AuthService.id(user),null,"CANCEL",null);stock(0,0);state(no,"CANCELLED");assertEquals(3,count("SELECT COUNT(*) FROM order_event WHERE order_id=?",raw(no).get("id")));code("STATE_CONFLICT",()->orders.act(no,AuthService.id(user),null,"DEMO_PAY",null));}
    @Test void concurrentPayAndCancelAlwaysHaveLegalSerializedOutcome()throws Exception{for(int i=0;i<8;i++){String no=create();var start=new CountDownLatch(1);var pool=Executors.newFixedThreadPool(2);try{var pay=pool.submit(()->{start.await();try{orders.act(no,AuthService.id(user),null,"DEMO_PAY",null);return "OK";}catch(Problem p){return p.code;}});var cancel=pool.submit(()->{start.await();orders.act(no,AuthService.id(user),null,"CANCEL",null);return "OK";});start.countDown();assertEquals("OK",cancel.get(10,TimeUnit.SECONDS));assertTrue(Set.of("OK","STATE_CONFLICT").contains(pay.get(10,TimeUnit.SECONDS)));state(no,"CANCELLED");stock(0,0);assertEquals(1,count("SELECT COUNT(*) FROM order_event WHERE order_id=? AND action='CANCEL'",raw(no).get("id")));}finally{pool.shutdownNow();}}}
    @Test void expiryBoundaryPayAndCancelCommitBeforeErrorAndAreReentrant(){for(String action:List.of("DEMO_PAY","CANCEL"))for(int mode=0;mode<3;mode++){String no=create();LocalDateTime expiry=now.plusMinutes(15);doReturn(mode==0?expiry.minusNanos(1):mode==1?expiry:expiry.plusSeconds(1)).when(clock).now();if(mode==0){orders.act(no,AuthService.id(user),null,action,null);state(no,action.equals("DEMO_PAY")?"CONFIRMED":"CANCELLED");}else{code("ORDER_EXPIRED",()->orders.act(no,AuthService.id(user),null,action,null));state(no,"EXPIRED");assertFalse(orders.expireOne(no));assertEquals(1,count("SELECT COUNT(*) FROM order_event WHERE order_id=? AND action='EXPIRE'",raw(no).get("id")));}doReturn(now).when(clock).now();}stock(0,2);}
    @Test void expiredCancelAlsoCommitsReleaseBefore409(){String no=create();doReturn(now.plusMinutes(15)).when(clock).now();code("ORDER_EXPIRED",()->orders.act(no,AuthService.id(user),null,"CANCEL",null));state(no,"EXPIRED");stock(0,0);}
    @Test void completeAtExactTimeKeepsSoldAndHasReasonAndAudit(){String no=create();orders.act(no,AuthService.id(user),null,"DEMO_PAY",null);doReturn(date.atStartOfDay().minusNanos(1)).when(clock).now();code("DEADLINE_PASSED",()->orders.act(no,null,admin,"COMPLETE","演示核验完成"));doReturn(date.atStartOfDay()).when(clock).now();code("DEADLINE_PASSED",()->orders.act(no,AuthService.id(user),null,"CANCEL",null));orders.act(no,null,admin,"COMPLETE","演示核验完成");orders.act(no,null,admin,"COMPLETE","重复确认");stock(0,2);state(no,"COMPLETED");assertEquals(1,count("SELECT COUNT(*) FROM operation_log WHERE admin_id=? AND action='ORDER_COMPLETE'",admin));assertEquals(1,count("SELECT COUNT(*) FROM order_event WHERE order_id=? AND action='COMPLETE'",raw(no).get("id")));}
    @Test void ticketUseClosesAtNextMidnightAndSweepMarksOnlyUnredeemedPaidOrders() throws Exception {
        String redeemed=create(),missed=create();
        long owner=AuthService.id(user);
        orders.act(redeemed,owner,null,"DEMO_PAY",null);
        orders.act(missed,owner,null,"DEMO_PAY",null);
        String redeemedPath="/api/v1/admin/orders/"+redeemed;
        String missedPath="/api/v1/admin/orders/"+missed;
        var reason=Map.of("reason","核对演示游客订单编号");
        var cutoff=date.plusDays(1).atStartOfDay();
        var scheduler=new OrderExpiryService(db,orders,clock,true);

        doReturn(cutoff.minusSeconds(1)).when(clock).now();
        scheduler.sweep();
        state(missed,"CONFIRMED");
        call("POST",redeemedPath+"/complete",reason,tokens.get(0),403);
        assertTrue(call("GET",redeemedPath,null,adminToken,200).at("/data/allowedActions/complete").asBoolean());
        assertEquals("COMPLETED",call("POST",redeemedPath+"/complete",reason,adminToken,200).at("/data/status").asText());
        stock(0,4);

        doReturn(cutoff).when(clock).now();
        assertFalse(call("GET",missedPath,null,adminToken,200).at("/data/allowedActions/complete").asBoolean());
        assertEquals("DEADLINE_PASSED",call("POST",missedPath+"/complete",reason,adminToken,409).path("code").asText());
        scheduler.sweep();
        scheduler.sweep();
        state(redeemed,"COMPLETED");
        state(missed,"UNUSED");
        assertEquals("COMPLETED",call("POST",redeemedPath+"/complete",reason,adminToken,200).at("/data/status").asText());
        JsonNode guest=call("GET","/api/v1/me/orders/"+missed,null,tokens.get(0),200).path("data");
        assertEquals(cutoff+"+08:00",guest.path("unusedAt").asText());
        assertFalse(guest.at("/allowedActions/cancel").asBoolean());
        assertFalse(guest.at("/allowedActions/requestRefund").asBoolean());
        assertEquals(1,call("GET","/api/v1/me/orders?type=TICKET&status=UNUSED",null,tokens.get(0),200).at("/data/total").asInt());
        assertEquals(1,count("SELECT COUNT(*) FROM order_event WHERE order_id=? AND action='MARK_UNUSED' AND actor_type='SYSTEM'",raw(missed).get("id")));
        assertEquals(1,count("SELECT COUNT(*) FROM order_event WHERE order_id=? AND action='COMPLETE'",raw(redeemed).get("id")));
        stock(0,4);
    }

    @Test void paidTicketCancelledBeforeCutoffCanApplyAndBeReviewedAfterwards() throws Exception {
        String no=create(),unpaid=create();
        String guest="/api/v1/me/orders/"+no;
        String adminPath="/api/v1/admin/orders/"+no;
        String ownerToken=tokens.get(0);
        addUser();
        String otherToken=tokens.get(1);
        var application=Map.of("reason","演示行程提前取消", "attempt",0);
        var review=Map.of("reason","需要补充行程变更说明", "attempt",1);

        call("POST","/api/v1/me/orders/"+unpaid+"/cancel",Map.of(),ownerToken,200);
        call("POST","/api/v1/me/orders/"+unpaid+"/request-refund",application,ownerToken,409);
        assertEquals("CONFIRMED",call("POST",guest+"/demo-pay",null,ownerToken,200).at("/data/status").asText());
        call("POST",guest+"/request-refund",application,ownerToken,409);
        doReturn(date.atStartOfDay().minusSeconds(1)).when(clock).now();
        var cancelled=call("POST",guest+"/cancel",Map.of(),ownerToken,200).path("data");
        assertEquals("CANCELLED",cancelled.path("status").asText());
        assertEquals("NOT_REQUESTED",cancelled.path("refundStatus").asText());
        stock(0,0);

        doReturn(date.atTime(11,0)).when(clock).now();
        call("POST",adminPath+"/refund",review,adminToken,409);
        call("POST",guest+"/request-refund",application,otherToken,404);
        call("POST",guest+"/request-refund",Map.of("reason"," ","attempt",0),ownerToken,400);
        var applied=call("POST",guest+"/request-refund",application,ownerToken,200).path("data");
        assertEquals("PENDING",applied.path("refundStatus").asText());
        assertEquals(1,applied.path("refundAttempt").asInt());
        assertEquals(1,call("GET","/api/v1/admin/orders?type=TICKET&refundStatus=PENDING&orderNo="+no,null,adminToken,200).at("/data/total").asInt());
        call("POST",adminPath+"/refund",review,ownerToken,403);
        var refused=call("POST",adminPath+"/reject-refund",review,adminToken,200).path("data");
        assertEquals("REJECTED",refused.path("refundStatus").asText());
        assertEquals("REJECTED",call("POST",guest+"/request-refund",application,ownerToken,200).at("/data/refundStatus").asText());
        var detail=call("GET",guest,null,ownerToken,200).path("data");
        assertEquals(review.get("reason"),detail.path("refundRejectionReason").asText());
        assertTrue(detail.at("/allowedActions/requestRefund").asBoolean());

        var second=call("POST",guest+"/request-refund",Map.of("reason","补充演示出行变动信息","attempt",1),ownerToken,200).path("data");
        assertEquals(2,second.path("refundAttempt").asInt());
        assertEquals("VERSION_CONFLICT",call("POST",adminPath+"/refund",review,adminToken,409).path("code").asText());
        var approval=Map.of("reason","核实后模拟退回全部票价","attempt",2);
        var approved=call("POST",adminPath+"/refund",approval,adminToken,200).path("data");
        assertEquals("CANCELLED",approved.path("status").asText());
        assertEquals("REFUNDED",approved.path("refundStatus").asText());
        assertEquals(2400,approved.path("refundedAmountCents").asInt());
        assertEquals("REFUNDED",call("POST",adminPath+"/refund",approval,adminToken,200).at("/data/refundStatus").asText());
        assertEquals(7,approved.path("events").size());
        var feed=call("GET","/api/v1/me/messages?size=2",null,ownerToken,200).path("data");
        // 同一用户还有一张未付款即取消的门票，创建、取消各产生一条消息。
        assertEquals(9,feed.path("total").asInt());
        assertEquals(no,feed.at("/items/0/target").asText());
        assertEquals("DEMO_REFUND",feed.at("/items/0/action").asText());
        assertEquals("REFUND_REQUEST",feed.at("/items/1/action").asText());
        assertFalse(feed.toString().contains(approval.get("reason").toString()));
        var older=call("GET","/api/v1/me/messages?page=2&size=2",null,ownerToken,200).path("data");
        assertEquals("REFUND_REJECT",older.at("/items/0/action").asText());
        assertNotEquals(feed.at("/items/1/id"),older.at("/items/1/id"));
        assertEquals(1,count("SELECT COUNT(*) FROM order_event WHERE order_id=? AND action='DEMO_REFUND'",raw(no).get("id")));
        stock(0,0);
    }
    @Test void failedJournalRollsBackOrderInventoryAndRequestKey(){doThrow(new IllegalStateException("M2 injected after stock write")).when(journal).write(anyLong(),nullable(String.class),anyString(),eq("CREATE"),anyString(),nullable(Long.class),nullable(String.class),any());var in=input();assertThrows(IllegalStateException.class,()->orders.create(in,user));stock(0,0);assertEquals(0,count("SELECT COUNT(*) FROM booking_order WHERE user_id=?",AuthService.id(user)));reset(journal);assertTrue(orders.create(in,user).created());}
    @Test void failedPaymentAndAdminAuditRollBackEveryState(){String no=create();doThrow(new IllegalStateException("M2 payment event failure")).when(journal).write(anyLong(),anyString(),anyString(),eq("DEMO_PAY"),anyString(),nullable(Long.class),nullable(String.class),any());assertThrows(IllegalStateException.class,()->orders.act(no,AuthService.id(user),null,"DEMO_PAY",null));stock(2,0);state(no,"PENDING_PAYMENT");reset(journal);orders.act(no,AuthService.id(user),null,"DEMO_PAY",null);doThrow(new IllegalStateException("M2 audit failure")).when(audit).write(eq(admin),eq("ORDER_CANCEL"),anyString(),anyString(),any(),any(),any());assertThrows(IllegalStateException.class,()->orders.act(no,null,admin,"CANCEL","故障回滚"));stock(0,2);state(no,"CONFIRMED");}
    @Test void transientFailureRetriesAtMostTwiceInFreshTransactions(){var attempts=new AtomicInteger();doAnswer(inv->{if(attempts.incrementAndGet()<3)throw new CannotAcquireLockException("injected transient");return inv.callRealMethod();}).when(journal).write(anyLong(),nullable(String.class),anyString(),eq("CREATE"),anyString(),nullable(Long.class),nullable(String.class),any());String no=create();assertEquals(3,attempts.get());stock(2,0);assertEquals(1,count("SELECT COUNT(*) FROM order_event WHERE order_id=?",raw(no).get("id")));reset(journal);doThrow(new CannotAcquireLockException("persistent transient")).when(journal).write(anyLong(),nullable(String.class),anyString(),eq("CREATE"),anyString(),nullable(Long.class),nullable(String.class),any());code("RETRY_LATER",()->orders.create(input(),user));stock(2,0);verify(journal,times(3)).write(anyLong(),nullable(String.class),anyString(),eq("CREATE"),anyString(),nullable(Long.class),nullable(String.class),any());}
    @Test void sweepRecoversFailedOrderAndDoesNotStopOtherOrders(){String failed=create(),other=create();long id=((Number)raw(failed).get("id")).longValue();doReturn(now.plusMinutes(16)).when(clock).now();doThrow(new IllegalStateException("expiry injected")).when(journal).write(eq(id),anyString(),anyString(),eq("EXPIRE"),anyString(),nullable(Long.class),nullable(String.class),any());var scheduler=new OrderExpiryService(db,orders,clock,true);scheduler.sweep();state(failed,"PENDING_PAYMENT");state(other,"EXPIRED");stock(2,0);reset(journal);scheduler.sweep();scheduler.sweep();state(failed,"EXPIRED");stock(0,0);assertEquals(2,count("SELECT COUNT(*) FROM order_event e JOIN booking_order o ON o.id=e.order_id WHERE o.ticket_product_id=? AND action='EXPIRE'",product));}
    @Test void expiryScanIsBoundedToTenHundredRowBatchesAndResumesAcrossFailedOrders(){
        db.update("UPDATE ticket_inventory SET total_count=2000 WHERE ticket_product_id=?",product);var numbers=new ArrayList<String>();
        for(int i=0;i<1001;i++)numbers.add(orders.create(input(UUID.randomUUID().toString(),1,1200,date),user).orderNo());stock(1001,0);
        long bad=((Number)raw(numbers.get(0)).get("id")).longValue();doReturn(now.plusMinutes(16)).when(clock).now();
        doThrow(new IllegalStateException("bounded batch recovery fixture")).when(journal).write(eq(bad),anyString(),anyString(),eq("EXPIRE"),anyString(),nullable(Long.class),nullable(String.class),any());
        var scanner=new OrderExpiryService(db,orders,clock,true);scanner.sweep();
        assertEquals(999,count("SELECT COUNT(*) FROM booking_order WHERE user_id=? AND status='EXPIRED'",users.get(0)));state(numbers.get(0),"PENDING_PAYMENT");state(numbers.get(1000),"PENDING_PAYMENT");stock(2,0);
        reset(journal);scanner.sweep();scanner.sweep();stock(0,0);
        assertEquals(1001,count("SELECT COUNT(*) FROM booking_order WHERE user_id=? AND status='EXPIRED'",users.get(0)));
        assertEquals(1001,count("SELECT COUNT(*) FROM order_event e JOIN booking_order o ON o.id=e.order_id WHERE o.user_id=? AND action='EXPIRE'",users.get(0)));
    }
    @Test void hiddenProductsBlockNewOrdersButSnapshotsStillProcess(){String no=create();db.update("UPDATE scenic_spot SET status='HIDDEN',name='更名' WHERE id=?",scenic);db.update("UPDATE ticket_product SET status='DISABLED',name='更改票名' WHERE id=?",product);code("NOT_FOUND",()->orders.create(input(),user));assertEquals(prefix,orders.detail(no,AuthService.id(user)).get("resourceName"));assertNull(orders.detail(no,AuthService.id(user)).get("coverUrl"));orders.act(no,AuthService.id(user),null,"DEMO_PAY",null);orders.act(no,AuthService.id(user),null,"CANCEL",null);stock(0,0);}
    @Test void disableAndCreateSerializeOnSharedUserLock()throws Exception{
        long uid=AuthService.id(user);var locked=new CountDownLatch(1);var release=new CountDownLatch(1);var pool=Executors.newFixedThreadPool(2);try{var disable=pool.submit(()->baseTx.execute(s->{db.queryForMap("SELECT id FROM app_user WHERE id=? FOR UPDATE",uid);locked.countDown();try{release.await(5,TimeUnit.SECONDS);}catch(InterruptedException e){Thread.currentThread().interrupt();throw new IllegalStateException(e);}db.update("UPDATE app_user SET status='DISABLED' WHERE id=?",uid);db.update("UPDATE auth_session SET revoked_at=NOW() WHERE user_id=?",uid);return true;}));assertTrue(locked.await(5,TimeUnit.SECONDS));var create=pool.submit(()->{try{orders.create(input(),user);return "CREATED";}catch(Problem p){return p.code;}});release.countDown();assertTrue(disable.get());assertEquals("ACCOUNT_DISABLED",create.get(10,TimeUnit.SECONDS));stock(0,0);}finally{release.countDown();pool.shutdownNow();}}
    @Test void httpContractsIdentityFieldWhitelistAndMaskedLists()throws Exception{
        var in=input();call("POST","/api/v1/orders",in,null,401);call("POST","/api/v1/orders",in,adminToken,403);var forged=json.convertValue(in,new com.fasterxml.jackson.core.type.TypeReference<LinkedHashMap<String,Object>>(){});forged.put("userId","1");call("POST","/api/v1/orders",forged,tokens.get(0),400);forged.remove("userId");forged.put("quantity",0);call("POST","/api/v1/orders",forged,tokens.get(0),400);
        var created=call("POST","/api/v1/orders",in,tokens.get(0),201).path("data");String no=created.path("orderNo").asText();assertEquals(no,call("POST","/api/v1/orders",in,tokens.get(0),200).path("data").path("orderNo").asText());addUser();var denial=call("GET","/api/v1/me/orders/"+no,null,tokens.get(1),404);assertTrue(denial.path("errorDetails").isNull());call("POST","/api/v1/me/orders/"+no+"/demo-pay",null,tokens.get(1),404);
        var list=call("GET","/api/v1/me/orders?size=1",null,tokens.get(0),200).path("data");assertEquals(1,list.path("items").size());assertFalse(list.toString().contains("13800001234"));assertFalse(list.toString().contains("contact_phone_cipher"));assertEquals("*******1234",list.path("items").get(0).path("contactPhoneMasked").asText());
        var detail=call("GET","/api/v1/admin/orders/"+no,null,adminToken,200).path("data");assertFalse(detail.has("contactPhone"));
        assertEquals("*******1234",detail.path("contactPhoneMasked").asText());
        var revealed=call("GET","/api/v1/admin/orders/"+no+"?revealPhone=true",null,adminToken,200).path("data");
        assertEquals("13800001234",revealed.path("contactPhone").asText());
        assertEquals(1,count("SELECT COUNT(*) FROM operation_log WHERE action='ORDER_PHONE_VIEW' AND target_id=?",no));
        var messages=call("GET","/api/v1/me/messages",null,tokens.get(0),200).path("data");
        assertEquals(no,messages.at("/items/0/target").asText());
        assertEquals("CREATE",messages.at("/items/0/action").asText());
        assertFalse(messages.toString().contains("contact"));
        assertEquals(0,call("GET","/api/v1/me/messages",null,tokens.get(1),200).at("/data/total").asInt(-1));
        String logPath="/api/v1/admin/operation-logs?orderNo=";
        var trace=call("GET",logPath+no.toUpperCase(java.util.Locale.ROOT),null,adminToken,200).path("data");
        assertEquals(1,trace.path("total").asInt());
        assertEquals(no,trace.at("/items/0/targetId").asText());
        assertEquals("ORDER_PHONE_VIEW",trace.at("/items/0/action").asText());
        assertEquals(0,call("GET",logPath+no+"&targetType=HOTEL",null,adminToken,200).at("/data/total").asInt(-1));
        call("GET",logPath+"123",null,adminToken,400);
        call("GET",logPath+no,null,tokens.get(0),403);
        assertEquals("CREATE",detail.path("events").get(0).path("action").asText());call("POST","/api/v1/admin/orders/"+no+"/cancel",Map.of(),adminToken,400);call("POST","/api/v1/admin/orders/"+no+"/cancel",Map.of("reason","演示取消"),adminToken,200);stock(0,0);
    }
    @Test void lostResponseLookupIsScopedToOwnerAndAdvertisesCurrentWindow()throws Exception {
        var in=input();var first=orders.create(in,user);addUser();
        String query="/api/v1/me/orders?clientRequestId="+in.clientRequestId();
        var mine=call("GET",query,null,tokens.get(0),200).path("data");
        assertEquals(in.clientRequestId(),mine.path("clientRequestId").asText());
        assertEquals(first.orderNo(),mine.path("items").get(0).path("orderNo").asText());
        assertEquals(0,call("GET",query,null,tokens.get(1),200).path("data").path("total").asInt());
        call("GET","/api/v1/me/orders?clientRequestId=invalid",null,tokens.get(0),400);
        var shortWindow=new TicketService(db,null,null,null,clock,30);
        var products=(List<?>)shortWindow.list(scenic,false,1,10,"");
        assertEquals(30,((Map<?,?>)products.get(0)).get("bookingWindowDays"));
        assertEquals(30,shortWindow.calendar(product,now.toLocalDate(),now.toLocalDate().plusDays(29),false).size());
    }
    @Test void ticketHttpValidationAndAlreadyOrderedParentCannotChange()throws Exception{
        call("GET","/api/v1/admin/tickets",null,null,401);call("GET","/api/v1/spots/"+scenic+"/tickets",null,null,200);
        call("PUT","/api/v1/admin/tickets/"+product+"/calendar",Map.of("days",List.of(Map.of("date",date.toString(),"priceCents",100000001,"totalCount",1,"saleStatus","OPEN","version",1))),adminToken,400);
        create();db.update("INSERT INTO scenic_spot(category_id,name,city,address,latitude,longitude,summary,description,open_hours,cover_asset_id,gallery_asset_ids,created_at,updated_at) SELECT category_id,CONCAT(name,'other'),city,address,latitude,longitude,summary,description,open_hours,cover_asset_id,gallery_asset_ids,created_at,updated_at FROM scenic_spot WHERE id=?",scenic);long other=db.queryForObject("SELECT id FROM scenic_spot WHERE name=?",Long.class,prefix+"other");try{code("STATE_CONFLICT",()->tickets.save(Long.toString(product),new TicketService.TicketWrite(Long.toString(other),"改属","测试","ENABLED",1),admin));}finally{db.update("DELETE FROM scenic_spot WHERE id=?",other);}
    }
    @Test void ticketOrderWindowQuantitiesAndMidnightExpiryHaveExactBoundaries()throws Exception{
        LocalDate today=now.toLocalDate(),last=today.plusDays(89);
        tickets.writeCalendar(product,new TicketService.CalendarWrite(List.of(new TicketService.DayWrite(today,1200L,20,"OPEN",null),new TicketService.DayWrite(last,1200L,20,"OPEN",null))),admin);
        assertEquals(90,tickets.calendar(product,today,last,false).size());
        code("DEADLINE_PASSED",()->orders.create(input(UUID.randomUUID().toString(),1,1200,today),user));
        code("INVALID_ARGUMENT",()->orders.create(input(UUID.randomUUID().toString(),1,1200,today.minusDays(1)),user));
        code("INVALID_ARGUMENT",()->orders.create(input(UUID.randomUUID().toString(),1,1200,today.plusDays(90)),user));
        String no=orders.create(input(UUID.randomUUID().toString(),5,6000,last),user).orderNo();assertEquals(6000,((Number)raw(no).get("amount_cents")).longValue());
        for(int invalid:List.of(0,6))call("POST","/api/v1/orders",input(UUID.randomUUID().toString(),invalid,0,date),tokens.get(0),400);
        doReturn(date.minusDays(1).atTime(23,55)).when(clock).now();no=create();assertEquals(date.atStartOfDay().toString()+"+08:00",orders.detail(no,AuthService.id(user)).get("expiresAt"));
        doReturn(date.atStartOfDay()).when(clock).now();final String clipped=no;code("ORDER_EXPIRED",()->orders.act(clipped,AuthService.id(user),null,"DEMO_PAY",null));state(no,"EXPIRED");stock(0,0);
    }
    @Test void allSixteenM2RoutesAreRegisteredAndAuthenticateBeforeMalformedBodies()throws Exception{
        var endpoints=List.of("U17 GET /api/v1/spots/"+scenic+"/tickets","U18 GET /api/v1/tickets/"+product+"/calendar",
            "A19 GET /api/v1/admin/tickets","A20 POST /api/v1/admin/tickets","A21 PUT /api/v1/admin/tickets/"+product,"A22 GET /api/v1/admin/tickets/"+product+"/calendar","A23 PUT /api/v1/admin/tickets/"+product+"/calendar",
            "U20 POST /api/v1/orders","U21 GET /api/v1/me/orders","U22 GET /api/v1/me/orders/T00000000000000000000000000000000","U23 POST /api/v1/me/orders/T00000000000000000000000000000000/demo-pay","U24 POST /api/v1/me/orders/T00000000000000000000000000000000/cancel",
            "A34 GET /api/v1/admin/orders","A35 GET /api/v1/admin/orders/T00000000000000000000000000000000","A36 POST /api/v1/admin/orders/T00000000000000000000000000000000/cancel","A37 POST /api/v1/admin/orders/T00000000000000000000000000000000/complete");
        var result=new ArrayList<Map<String,Object>>();
        for(String endpoint:endpoints){var p=endpoint.split(" ");var method=org.springframework.web.bind.annotation.RequestMethod.valueOf(p[1]);var path=org.springframework.http.server.PathContainer.parsePath(p[2]);
            var found=mappings.getHandlerMethods().entrySet().stream().filter(e->e.getKey().getMethodsCondition().getMethods().contains(method)&&e.getKey().getPathPatternsCondition()!=null&&e.getKey().getPathPatternsCondition().getPatterns().stream().anyMatch(pattern->pattern.matches(path))).toList();assertEquals(1,found.size(),endpoint);assertEquals("BookingController",found.get(0).getValue().getBeanType().getSimpleName());
            boolean publicRoute=Set.of("U17","U18").contains(p[0]);
            if(publicRoute){call(p[1],p[2]+(p[0].equals("U18")?"?startDate="+date+"&endDate="+date:""),null,null,200);call(p[1],p[2],null,"forged",401);}
            else{Object body=p[1].equals("GET")?null:Map.of("amountCents",1);call(p[1],p[2],body,null,401);call(p[1],p[2],body,p[0].startsWith("A")?tokens.get(0):adminToken,403);}
            result.add(Map.of("id",p[0],"method",p[1],"samplePath",p[2],"registered",true,"authenticationChecksPassed",true));
        }
        java.nio.file.Files.writeString(java.nio.file.Path.of(System.getProperty("m2.contract.report","../验收记录/M2_16接口注册与角色矩阵_20261019.json")),json.writerWithDefaultPrettyPrinter().writeValueAsString(Map.of("at",java.time.OffsetDateTime.now().toString(),"scope","16条映射、14条私有入口未认证与错误角色、2条公开读取及无效会话；不替代全部业务场景","items",result)));
    }
    @Test void allTicketAndOrderHttpRoutesHaveNormalBusinessFlows()throws Exception{
        var ticket=call("POST","/api/v1/admin/tickets",Map.of("scenicId",Long.toString(scenic),"name","HTTP免费演示票","bookingNotice","虚构测试票种","status","ENABLED"),adminToken,201).path("data");String id=ticket.path("id").asText();
        ticket=call("PUT","/api/v1/admin/tickets/"+id,Map.of("scenicId",Long.toString(scenic),"name","HTTP免费演示票","bookingNotice","修改后的虚构测试说明","status","ENABLED","version",1),adminToken,200).path("data");assertEquals(2,ticket.path("version").asInt());
        call("GET","/api/v1/admin/tickets?scenicId="+scenic,null,adminToken,200);
        call("PUT","/api/v1/admin/tickets/"+id+"/calendar",Map.of("days",List.of(Map.of("date",date.toString(),"priceCents",0,"totalCount",5,"saleStatus","OPEN"))),adminToken,200);
        call("GET","/api/v1/admin/tickets/"+id+"/calendar?startDate="+date+"&endDate="+date,null,adminToken,200);
        var in=json.convertValue(input(),new com.fasterxml.jackson.core.type.TypeReference<LinkedHashMap<String,Object>>(){});in.put("ticketProductId",id);in.put("quantity",5);in.put("expectedAmountCents",0);
        var created=call("POST","/api/v1/orders",in,tokens.get(0),201);assertEquals("OK",created.path("code").asText());assertTrue(created.path("serverTime").asText().endsWith("+08:00"));assertTrue(created.path("requestId").asText().matches("[0-9a-f-]{36}"));assertEquals(0,created.path("data").path("amountCents").asLong());String no=created.path("data").path("orderNo").asText();
        call("GET","/api/v1/me/orders",null,tokens.get(0),200);call("GET","/api/v1/me/orders/"+no,null,tokens.get(0),200);
        assertEquals("CONFIRMED",call("POST","/api/v1/me/orders/"+no+"/demo-pay",null,tokens.get(0),200).path("data").path("status").asText());
        assertEquals("CANCELLED",call("POST","/api/v1/me/orders/"+no+"/cancel",Map.of(),tokens.get(0),200).path("data").path("status").asText());
        call("POST","/api/v1/admin/orders/"+no+"/cancel",Map.of("reason","重放取消"),adminToken,200);
        assertEquals(1,call("GET","/api/v1/admin/orders?status=CANCELLED&userId="+users.get(0),null,adminToken,200).path("data").path("total").asInt());
        assertEquals(3,call("GET","/api/v1/admin/orders/"+no,null,adminToken,200).path("data").path("events").size());
        String due=create();orders.act(due,AuthService.id(user),null,"DEMO_PAY",null);doReturn(date.atStartOfDay()).when(clock).now();
        assertEquals("COMPLETED",call("POST","/api/v1/admin/orders/"+due+"/complete",Map.of("reason","HTTP到时完成验收"),adminToken,200).path("data").path("status").asText());stock(0,2);
    }
    @Test void ordersCannotBeEditedArbitrarilyAndUserHistorySurvivesDisable()throws Exception{
        String no=create();long owner=AuthService.id(user);
        call("PUT","/api/v1/admin/orders/"+no,Map.of("amountCents",1,"status","COMPLETED"),adminToken,404);
        call("POST","/api/v1/admin/orders/"+no+"/cancel",Map.of("reason","伪造附加字段","amountCents",1),adminToken,400);
        assertEquals(2400,((Number)raw(no).get("amount_cents")).longValue());state(no,"PENDING_PAYMENT");stock(2,0);
        assertEquals(1,call("GET","/api/v1/admin/users/"+owner,null,adminToken,200).path("data").path("orderCount").asInt());
        call("PATCH","/api/v1/admin/users/"+owner+"/status",Map.of("status","DISABLED","version",1,"reason","M2历史保留验收"),adminToken,200);
        assertEquals(1,call("GET","/api/v1/admin/users/"+owner,null,adminToken,200).path("data").path("orderCount").asInt());
        assertEquals("ACCOUNT_DISABLED",call("POST","/api/v1/orders",input(),tokens.get(0),403).path("code").asText());assertEquals(1,count("SELECT COUNT(*) FROM booking_order WHERE user_id=?",owner));
        call("POST","/api/v1/admin/orders/"+no+"/cancel",Map.of("reason","禁用后管理员处理历史订单"),adminToken,200);stock(0,0);state(no,"CANCELLED");
    }
}
