package cn.fujian.tourism;

import cn.fujian.tourism.auth.AuthService;
import cn.fujian.tourism.booking.*;
import cn.fujian.tourism.common.*;
import cn.fujian.tourism.media.*;
import com.fasterxml.jackson.databind.*;
import java.math.BigDecimal;
import java.time.*;
import java.util.*;
import java.util.concurrent.*;
import java.nio.file.*;
import org.junit.jupiter.api.*;
import org.junit.jupiter.api.condition.EnabledIfSystemProperty;
import org.slf4j.MDC;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.mock.web.*;
import org.springframework.test.context.bean.override.mockito.MockitoSpyBean;
import org.springframework.test.web.servlet.*;
import org.springframework.transaction.support.TransactionTemplate;
import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.*;

@SpringBootTest(properties={"app.order-expiry-enabled=false","app.media-cleanup-enabled=false","app.demo-payment-enabled=true","app.order-phone-key=AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA="})
@AutoConfigureMockMvc
@EnabledIfSystemProperty(named="database.tests",matches="true")
class M3HotelTest {
    @Autowired JdbcTemplate db;@Autowired AuthService auth;@Autowired HotelService hotels;@Autowired OrderService orders;
    @Autowired TicketService tickets;@Autowired MediaService media;@Autowired MediaCleanupService cleanup;@Autowired ObjectMapper json;
    @Autowired MockMvc mvc;@Autowired TransactionTemplate baseTx;
    @MockitoSpyBean BusinessClock clock;@MockitoSpyBean OrderJournal journal;@MockitoSpyBean Audit audit;
    String prefix,adminToken;long admin,category,scenic,hotel,room,asset;LocalDateTime now;LocalDate date;
    List<Long> users=new ArrayList<>(),assets=new ArrayList<>(),hotelsCreated=new ArrayList<>();List<String> tokens=new ArrayList<>();Map<String,Object> user;
    @BeforeEach void setup()throws Exception {
        prefix="m3_"+UUID.randomUUID().toString().substring(0,12);MDC.put("requestId",prefix);now=Api.now().withNano(0);date=now.toLocalDate().plusDays(2);doReturn(now).when(clock).now();
        db.update("INSERT INTO admin_user(username,password_hash,display_name,created_at,updated_at) VALUES (?,?,'M3虚构验收',NOW(),NOW())",prefix,auth.hashPassword("FixtureOnly_12345678"));admin=db.queryForObject("SELECT id FROM admin_user WHERE username=?",Long.class,prefix);adminToken=auth.login(prefix,"FixtureOnly_12345678").get("token").toString();asset=upload();
        db.update("INSERT INTO scenic_category(name,created_at,updated_at) VALUES (?,NOW(),NOW())",prefix);category=db.queryForObject("SELECT id FROM scenic_category WHERE name=?",Long.class,prefix);
        db.update("INSERT INTO scenic_spot(category_id,name,city,address,latitude,longitude,summary,description,open_hours,cover_asset_id,gallery_asset_ids,status,created_at,updated_at) VALUES (?,?,'福州','M3虚构地点',26,119,'测试资源','仅测试','仅测试',?,'[]','PUBLISHED',NOW(),NOW())",category,prefix,asset);scenic=db.queryForObject("SELECT id FROM scenic_spot WHERE name=?",Long.class,prefix);
        hotel=newHotel("演示山海客栈");hotels.status(hotel,new HotelService.HotelStatus("PUBLISHED",1),admin);
        room=Long.parseLong(hotels.saveRoom(null,roomWrite(hotel,"演示双床房",null),admin).get("id").toString());
        hotels.writeCalendar(room,new TicketService.CalendarWrite(List.of(day(date,1000,20,null),day(date.plusDays(1),2000,20,null),day(date.plusDays(2),3000,20,null),day(date.plusDays(3),9000,20,null))),admin);
        user=addUser();
    }
    long upload()throws Exception{var out=new java.io.ByteArrayOutputStream();javax.imageio.ImageIO.write(new java.awt.image.BufferedImage(2,2,java.awt.image.BufferedImage.TYPE_INT_RGB),"png",out);long id=Long.parseLong(media.upload(new MockMultipartFile("file","m3.png","image/png",out.toByteArray()),"RESOURCE_IMAGE",admin).get("id").toString());assets.add(id);return id;}
    HotelService.HotelWrite hotelWrite(String name,Integer version){return new HotelService.HotelWrite(name,"福州",Long.toString(scenic),"明确标记的虚构演示地址",new BigDecimal("26.000000"),new BigDecimal("119.000000"),"酒店预订功能测试数据，不用于实际出行",Long.toString(asset),List.of(),version);}
    long newHotel(String name){long id=Long.parseLong(hotels.saveHotel(null,hotelWrite(name,null),admin).get("id").toString());hotelsCreated.add(id);return id;}
    HotelService.RoomWrite roomWrite(long parent,String name,Integer version){return new HotelService.RoomWrite(Long.toString(parent),name,"两张单人床",2,"演示设施",null,"ENABLED",version);}
    TicketService.DayWrite day(LocalDate d,long price,int total,Integer version){return new TicketService.DayWrite(d,price,total,"OPEN",version);}
    Map<String,Object> addUser(){String open=prefix+"_"+users.size();db.update("INSERT INTO app_user(openid,nickname,created_at,updated_at) VALUES (?,'M3虚构用户',NOW(),NOW())",open);long id=db.queryForObject("SELECT id FROM app_user WHERE openid=?",Long.class,open);users.add(id);String token=auth.userSession(id,Map.of("id",Long.toString(id))).get("token").toString();tokens.add(token);var r=new MockHttpServletRequest();r.addHeader("Authorization","Bearer "+token);return auth.user(r);}
    @AfterEach void remove()throws Exception{
        reset(journal,audit);
        for(long id:users){db.update("DELETE FROM order_event WHERE order_id IN (SELECT id FROM booking_order WHERE user_id=?)",id);db.update("DELETE FROM order_inventory WHERE order_id IN (SELECT id FROM booking_order WHERE user_id=?)",id);db.update("DELETE FROM booking_order WHERE user_id=?",id);db.update("DELETE FROM auth_session WHERE user_id=?",id);db.update("DELETE FROM app_user WHERE id=?",id);}
        for(long id:hotelsCreated){db.update("DELETE FROM room_inventory WHERE room_type_id IN (SELECT id FROM room_type WHERE hotel_id=?)",id);db.update("DELETE FROM room_type WHERE hotel_id=?",id);db.update("DELETE FROM hotel WHERE id=?",id);}
        db.update("DELETE FROM scenic_spot WHERE id=?",scenic);db.update("DELETE FROM scenic_category WHERE id=?",category);
        Path root=Path.of(System.getenv().getOrDefault("MEDIA_DIR","./media")).toAbsolutePath().normalize();for(long id:assets){var rows=db.queryForList("SELECT storage_key FROM file_asset WHERE id=?",id);for(var row:rows){Path path=root.resolve(row.get("storage_key").toString()).normalize();assertTrue(path.startsWith(root));Files.deleteIfExists(path);}db.update("DELETE FROM file_asset WHERE id=?",id);}
        db.update("DELETE FROM operation_log WHERE admin_id=?",admin);db.update("DELETE FROM auth_session WHERE admin_id=?",admin);db.update("DELETE FROM admin_user WHERE id=?",admin);MDC.remove("requestId");
    }
    OrderService.OrderCreate input(String key,LocalDate in,LocalDate out,int quantity,long amount){return new OrderService.OrderCreate(key,"HOTEL",null,null,Long.toString(room),in,out,quantity,"M3虚构联系人","13800001234",amount);}
    OrderService.OrderCreate input(){return input(UUID.randomUUID().toString(),date,date.plusDays(3),2,12000);}
    String create(){return orders.create(input(),user).orderNo();}
    Problem code(String expected,org.junit.jupiter.api.function.Executable body){var p=assertThrows(Problem.class,body);assertEquals(expected,p.code);return p;}
    int count(String sql,Object...args){return db.queryForObject(sql,Integer.class,args);}
    void stock(int held,int sold){for(var d:List.of(date,date.plusDays(1),date.plusDays(2))){var row=db.queryForMap("SELECT held_count,sold_count FROM room_inventory WHERE room_type_id=? AND stay_date=?",room,d);assertEquals(held,((Number)row.get("held_count")).intValue());assertEquals(sold,((Number)row.get("sold_count")).intValue());}}
    void state(String no,String expected){assertEquals(expected,db.queryForObject("SELECT status FROM booking_order WHERE order_no=?",String.class,no));}
    @Test void tc24ThreeDifferentNightsTwoRoomsLeaveCheckoutUntouched(){String no=create();var detail=orders.detail(no,AuthService.id(user));assertEquals(12000L,((Number)detail.get("amountCents")).longValue());assertEquals(3L,detail.get("nightCount"));assertFalse(detail.containsKey("useDate"));assertEquals(3,((List<?>)detail.get("inventoryLines")).size());stock(2,0);assertEquals(0,count("SELECT held_count FROM room_inventory WHERE room_type_id=? AND stay_date=?",room,date.plusDays(3)));assertEquals(1,count("SELECT COUNT(*) FROM order_event e JOIN booking_order o ON o.id=e.order_id WHERE o.order_no=? AND action='CREATE'",no));assertEquals("13800001234",detail.get("contactPhone"));}
    @Test void tc25AvailabilityAndCreateIdentifyMiddleNightWithoutPartialHolds(){db.update("UPDATE room_inventory SET total_count=1 WHERE room_type_id=? AND stay_date=?",room,date.plusDays(1));var available=hotels.availability(room,date,date.plusDays(3),2);assertEquals(false,available.get("bookable"));assertEquals(List.of(date.plusDays(1).toString()),available.get("unavailableDates"));assertNull(available.get("amountCents"));var in=input();var failure=code("STOCK_INSUFFICIENT",()->orders.create(in,user));assertEquals(List.of(date.plusDays(1).toString()),((Map<?,?>)failure.details).get("unavailableDates"));stock(0,0);assertEquals(0,count("SELECT COUNT(*) FROM booking_order WHERE user_id=?",AuthService.id(user)));db.update("UPDATE room_inventory SET total_count=20 WHERE room_type_id=?",room);assertTrue(orders.create(in,user).created());stock(2,0);}
    @Test void missingAndClosedNightsAreUnbookableWithoutFakePrice(){db.update("DELETE FROM room_inventory WHERE room_type_id=? AND stay_date=?",room,date.plusDays(1));db.update("UPDATE room_inventory SET sale_status='CLOSED' WHERE room_type_id=? AND stay_date=?",room,date.plusDays(2));var value=hotels.availability(room,date,date.plusDays(3),1);assertEquals(List.of(date.plusDays(1).toString(),date.plusDays(2).toString()),value.get("unavailableDates"));var days=(List<?>)value.get("days");assertNull(((Map<?,?>)days.get(1)).get("priceCents"));code("STOCK_INSUFFICIENT",()->orders.create(input(),user));assertEquals(0,count("SELECT SUM(held_count) FROM room_inventory WHERE room_type_id=?",room));}
    @Test void tc26NightsQuantityAndLastNightWindowHaveExactBoundaries(){LocalDate today=now.toLocalDate();for(int nights:List.of(0,15))code("INVALID_ARGUMENT",()->hotels.availability(room,date,date.plusDays(nights),1));for(int q:List.of(0,6))code("INVALID_ARGUMENT",()->hotels.availability(room,date,date.plusDays(1),q));assertDoesNotThrow(()->hotels.availability(room,date,date.plusDays(14),1));assertDoesNotThrow(()->hotels.availability(room,today.plusDays(89),today.plusDays(90),5));code("INVALID_ARGUMENT",()->hotels.availability(room,today.plusDays(89),today.plusDays(91),1));code("INVALID_ARGUMENT",()->hotels.availability(room,today.minusDays(1),today,1));hotels.writeCalendar(room,new TicketService.CalendarWrite(List.of(day(today.plusDays(89),0,5,null))),admin);String no=orders.create(input(UUID.randomUUID().toString(),today.plusDays(89),today.plusDays(90),5,0),user).orderNo();assertEquals(0L,((Number)orders.detail(no,AuthService.id(user)).get("amountCents")).longValue());}
    @Test void changedNightReturnsCompleteNewPriceWithoutConsumingRequest(){var in=input();db.update("UPDATE room_inventory SET price_cents=2100 WHERE room_type_id=? AND stay_date=?",room,date.plusDays(1));var p=code("PRICE_CHANGED",()->orders.create(in,user));assertEquals(12200L,((Number)((Map<?,?>)p.details).get("currentAmountCents")).longValue());assertEquals(3,((List<?>)((Map<?,?>)p.details).get("priceLines")).size());stock(0,0);assertTrue(orders.create(input(in.clientRequestId(),date,date.plusDays(3),2,12200),user).created());}
    @Test void hotelIdempotencyIncludesEveryDateAndReplaysTerminalSnapshot(){var in=input();var first=orders.create(in,user);assertFalse(orders.create(in,user).created());assertEquals(first.orderNo(),orders.create(in,user).orderNo());code("IDEMPOTENCY_CONFLICT",()->orders.create(input(in.clientRequestId(),date,date.plusDays(2),2,6000),user));orders.act(first.orderNo(),AuthService.id(user),null,"CANCEL",null);assertEquals(first.orderNo(),orders.create(in,user).orderNo());stock(0,0);}

    @Test void nextStayCanStayWithinOneHotelAndRoom()throws Exception {
        long otherRoom=Long.parseLong(hotels.saveRoom(null,roomWrite(hotel,"演示大床房",null),admin).get("id").toString());
        hotels.writeCalendar(otherRoom,new TicketService.CalendarWrite(List.of(day(date.minusDays(1),500,5,null),day(date,500,5,null))),admin);
        long otherHotel=newHotel("演示另一家酒店");
        hotels.status(otherHotel,new HotelService.HotelStatus("PUBLISHED",1),admin);
        String base="/hotels/next-stay?checkIn="+date.minusDays(1)+"&checkOut="+date.plusDays(1)+"&quantity=2";
        assertEquals("CURRENT_AVAILABLE",call("GET",base+"&scenicId="+scenic,null,null,200).path("data").path("status").asText());
        var result=call("GET",base+"&hotelId="+hotel+"&roomTypeId="+room,null,null,200).path("data");
        assertEquals(Long.toString(hotel),result.path("hotelId").asText());
        assertEquals(Long.toString(room),result.path("roomTypeId").asText());
        assertEquals("SUGGESTED",result.path("status").asText());
        var suggestion=result.path("suggestion");
        assertEquals(date.toString(),suggestion.path("checkIn").asText());
        assertEquals(date.plusDays(2).toString(),suggestion.path("checkOut").asText());
        assertEquals(2,suggestion.path("quantity").asInt());
        assertEquals(2,suggestion.path("nightCount").asInt());
        assertEquals(6000,suggestion.path("amountCents").asInt());
        assertEquals("UNAVAILABLE",call("GET",base+"&hotelId="+otherHotel+"&roomTypeId="+room,null,null,200).path("data").path("status").asText());
        assertEquals("INVALID_ARGUMENT",call("GET",base+"&hotelId="+hotel,null,null,400).path("code").asText());
    }
    @Test void tc27LateCheckInDateOrdersHoldForFifteenMinutesButStopAtMidnight()throws Exception {
        LocalDate today=now.toLocalDate(),tomorrow=today.plusDays(1);
        hotels.writeCalendar(room,new TicketService.CalendarWrite(List.of(day(today,1000,20,null))),admin);
        var evening=today.atTime(20,30);
        doReturn(evening).when(clock).now();
        assertEquals(true,hotels.availability(room,today,tomorrow,1).get("bookable"));
        var first=call("POST","/orders",input(UUID.randomUUID().toString(),today,tomorrow,1,1000),tokens.get(0),201).path("data");
        assertEquals(Api.date(evening.plusMinutes(15)),first.path("expiresAt").asText());
        call("POST","/me/orders/"+first.path("orderNo").asText()+"/cancel",Map.of(),tokens.get(0),200);
        doReturn(today.atTime(23,55)).when(clock).now();
        var beforeMidnight=call("POST","/orders",input(UUID.randomUUID().toString(),today,tomorrow,1,1000),tokens.get(0),201).path("data");
        var expires=call("POST","/orders",input(UUID.randomUUID().toString(),today,tomorrow,1,1000),tokens.get(0),201).path("data");
        assertEquals(Api.date(tomorrow.atStartOfDay()),expires.path("expiresAt").asText());
        assertEquals(Api.date(tomorrow.atStartOfDay()),expires.path("cancelDeadline").asText());
        String paidNo=beforeMidnight.path("orderNo").asText(),expiredNo=expires.path("orderNo").asText();
        doReturn(tomorrow.atStartOfDay().minusSeconds(1)).when(clock).now();
        assertEquals("CONFIRMED",call("POST","/me/orders/"+paidNo+"/demo-pay",null,tokens.get(0),200).path("data").path("status").asText());
        doReturn(tomorrow.atStartOfDay()).when(clock).now();
        call("POST","/orders",input(UUID.randomUUID().toString(),today,tomorrow,1,1000),tokens.get(0),400);
        assertEquals("ORDER_EXPIRED",call("POST","/me/orders/"+expiredNo+"/demo-pay",null,tokens.get(0),409).path("code").asText());
        state(expiredNo,"EXPIRED");
        assertEquals(0,count("SELECT held_count FROM room_inventory WHERE room_type_id=? AND stay_date=?",room,today));
        assertEquals(1,count("SELECT sold_count FROM room_inventory WHERE room_type_id=? AND stay_date=?",room,today));
    }
    @Test void tc27ConfirmedCancellationBeforeAtAndAfterMidnight(){for(int mode=0;mode<3;mode++){doReturn(now).when(clock).now();String no=create();orders.act(no,AuthService.id(user),null,"DEMO_PAY",null);var deadline=date.plusDays(1).atStartOfDay();doReturn(mode==0?deadline.minusNanos(1):mode==1?deadline:deadline.plusSeconds(1)).when(clock).now();if(mode==0){orders.act(no,AuthService.id(user),null,"CANCEL",null);orders.act(no,AuthService.id(user),null,"CANCEL",null);state(no,"CANCELLED");}else{code("DEADLINE_PASSED",()->orders.act(no,AuthService.id(user),null,"CANCEL",null));state(no,"CONFIRMED");}}stock(0,4);}
    @Test void hotelHttpCheckInAndFinishRequireAdminAndCorrectDates()throws Exception {
        String no=create(),adminPath="/admin/orders/"+no,userPath="/me/orders/"+no;
        var checkIn=Map.of("reason","演示入住登记");
        var finish=Map.of("reason","演示离店核验");
        call("POST",adminPath+"/check-in",checkIn,null,401);
        call("POST",adminPath+"/check-in",checkIn,tokens.get(0),403);
        call("POST",adminPath+"/check-in",checkIn,adminToken,409);
        call("POST",userPath+"/demo-pay",null,tokens.get(0),200);
        stock(0,2);
        assertEquals("DEADLINE_PASSED",call("POST",adminPath+"/check-in",checkIn,adminToken,409).path("code").asText());
        doReturn(date.atStartOfDay()).when(clock).now();
        call("POST",adminPath+"/check-in",Map.of("reason","  "),adminToken,400);
        var checkedIn=call("POST",adminPath+"/check-in",checkIn,adminToken,200).path("data");
        assertEquals("CHECKED_IN",checkedIn.path("status").asText());
        assertEquals(Api.date(date.atStartOfDay()),checkedIn.path("checkedInAt").asText());
        assertFalse(checkedIn.path("allowedActions").path("cancel").asBoolean());
        assertEquals("CHECKED_IN",call("POST",userPath+"/demo-pay",null,tokens.get(0),200).path("data").path("status").asText());
        call("POST",adminPath+"/check-in",checkIn,adminToken,200);
        assertEquals(no,call("GET","/me/orders?type=HOTEL&status=CHECKED_IN",null,tokens.get(0),200)
            .path("data").path("items").get(0).path("orderNo").asText());
        assertEquals("DEADLINE_PASSED",call("POST",adminPath+"/complete",finish,adminToken,409).path("code").asText());
        doReturn(date.plusDays(3).atTime(12,0)).when(clock).now();
        var completed=call("POST",adminPath+"/complete",finish,adminToken,200).path("data");
        assertEquals("COMPLETED",completed.path("status").asText());
        assertEquals("NONE",completed.path("refundStatus").asText());
        assertEquals(checkedIn.path("checkedInAt"),completed.path("checkedInAt"));
        call("POST",adminPath+"/complete",finish,adminToken,200);
        assertEquals(List.of("CREATE","DEMO_PAY","CHECK_IN","COMPLETE"),orderActions(no));
        stock(0,2);
    }

    @Test void hotelRefundRejectsStaleReviewsAndAllowsOwnerToResubmit()throws Exception {
        String no=create(),adminPath="/admin/orders/"+no,userPath="/me/orders/"+no;
        String owner=tokens.get(0);
        var firstReview=Map.of("reason","请补充行程变化说明","attempt",1);
        var application=Map.of("reason","行程调整，申请演示退款","attempt",0);
        call("POST",adminPath+"/refund",firstReview,adminToken,409);
        call("POST",userPath+"/request-refund",application,owner,409);
        call("POST",userPath+"/demo-pay",null,owner,200);
        var cancelled=call("POST",adminPath+"/cancel",Map.of("reason","演示后台取消"),adminToken,200).path("data");
        assertEquals("CANCELLED",cancelled.path("status").asText());
        assertEquals("NOT_REQUESTED",cancelled.path("refundStatus").asText());
        assertFalse(cancelled.path("allowedActions").path("refund").asBoolean());
        assertFalse(cancelled.path("allowedActions").path("rejectRefund").asBoolean());
        assertEquals(0,refundQueueCount(no,"PENDING"));
        stock(0,0);
        addUser();
        call("POST",userPath+"/request-refund",application,null,401);
        call("POST",userPath+"/request-refund",application,adminToken,403);
        call("POST",userPath+"/request-refund",application,tokens.get(1),404);
        call("POST",userPath+"/request-refund",Map.of("reason","   ","attempt",0),owner,400);
        assertTrue(call("GET",userPath,null,owner,200).path("data").path("allowedActions").path("requestRefund").asBoolean());
        var applied=call("POST",userPath+"/request-refund",application,owner,200).path("data");
        assertEquals("PENDING",applied.path("refundStatus").asText());
        assertEquals(1,applied.path("refundAttempt").asInt());
        assertEquals(Api.date(now),applied.path("refundRequestedAt").asText());
        assertFalse(applied.path("allowedActions").path("requestRefund").asBoolean());
        call("POST",userPath+"/request-refund",application,owner,200);
        var adminOrder=call("GET",adminPath,null,adminToken,200).path("data");
        assertTrue(adminOrder.path("allowedActions").path("refund").asBoolean());
        assertTrue(adminOrder.path("allowedActions").path("rejectRefund").asBoolean());
        assertEquals(application.get("reason"),adminOrder.path("refundRequestReason").asText());
        assertEquals(1,refundQueueCount(no,"PENDING"));
        call("POST",adminPath+"/reject-refund",firstReview,owner,403);
        call("POST",adminPath+"/reject-refund",Map.of("reason","   ","attempt",1),adminToken,400);
        call("POST",adminPath+"/reject-refund",firstReview,adminToken,200);
        call("POST",adminPath+"/reject-refund",firstReview,adminToken,200);
        var rejected=call("GET",userPath,null,owner,200).path("data");
        assertEquals("REJECTED",rejected.path("refundStatus").asText());
        assertEquals(firstReview.get("reason"),rejected.path("refundRejectionReason").asText());
        assertTrue(rejected.path("allowedActions").path("requestRefund").asBoolean());
        assertEquals(1,refundQueueCount(no,"REJECTED"));
        assertEquals(0,refundQueueCount(no,"PENDING"));
        call("POST",userPath+"/request-refund",application,owner,200);
        assertEquals("REJECTED",call("GET",userPath,null,owner,200).path("data").path("refundStatus").asText());
        var second=Map.of("reason","已补充行程改期说明","attempt",1);
        assertEquals(2,call("POST",userPath+"/request-refund",second,owner,200).path("data").path("refundAttempt").asInt());
        assertEquals("VERSION_CONFLICT",call("POST",adminPath+"/refund",firstReview,adminToken,409).path("code").asText());
        stock(0,0);
        var approval=Map.of("reason","核对补充说明后同意","attempt",2);
        var refunded=call("POST",adminPath+"/refund",approval,adminToken,200).path("data");
        call("POST",adminPath+"/refund",approval,adminToken,200);
        assertEquals("CANCELLED",refunded.path("status").asText());
        assertEquals("REFUNDED",refunded.path("refundStatus").asText());
        assertEquals(Api.date(now),refunded.path("refundedAt").asText());
        var userView=call("GET",userPath,null,owner,200).path("data");
        assertEquals(refunded.path("refundStatus"),userView.path("refundStatus"));
        assertEquals(0,refundQueueCount(no,"PENDING"));
        assertEquals(12000,userView.path("refundedAmountCents").asInt());
        assertEquals(List.of("CREATE","DEMO_PAY","CANCEL","REFUND_REQUEST","REFUND_REJECT","REFUND_REQUEST","DEMO_REFUND"),orderActions(no));
        assertEquals(1,count("SELECT COUNT(*) FROM operation_log WHERE admin_id=? AND action='ORDER_DEMO_REFUND'",admin));
        stock(0,0);
        String unpaid=create();
        var unpaidCancellation=call("POST","/me/orders/"+unpaid+"/cancel",Map.of(),owner,200).path("data");
        assertEquals("NONE",unpaidCancellation.path("refundStatus").asText());
        call("POST","/me/orders/"+unpaid+"/request-refund",application,owner,409);
        stock(0,0);
    }

    private int refundQueueCount(String orderNo,String status)throws Exception {
        return call("GET","/admin/orders?orderNo="+orderNo+"&refundStatus="+status,null,adminToken,200).path("data").path("total").asInt();
    }

    @Test void onlyHotelOrderOwnerCanConfirmPaidCheckInDuringTheStay()throws Exception {
        String no=create(),path="/me/orders/"+no;
        String guest=tokens.get(0);
        String other=addUser().get("id").toString();
        call("POST",path+"/check-in",null,null,401);
        call("POST",path+"/check-in",null,adminToken,403);
        call("POST",path+"/check-in",null,tokens.get(1),404);
        call("POST",path+"/check-in",null,guest,409);
        call("POST",path+"/demo-pay",null,guest,200);
        assertEquals("DEADLINE_PASSED",call("POST",path+"/check-in",null,guest,409).path("code").asText());
        assertFalse(call("GET",path,null,guest,200).path("data").path("allowedActions").path("checkIn").asBoolean());
        doReturn(date.atStartOfDay()).when(clock).now();
        assertTrue(call("GET",path,null,guest,200).path("data").path("allowedActions").path("checkIn").asBoolean());
        var confirmed=call("POST",path+"/check-in",null,guest,200).path("data");
        assertEquals("CHECKED_IN",confirmed.path("status").asText());
        assertEquals(Api.date(date.atStartOfDay()),confirmed.path("checkedInAt").asText());
        assertFalse(confirmed.path("allowedActions").path("checkIn").asBoolean());
        call("POST",path+"/cancel",Map.of(),guest,409);
        call("POST",path+"/check-in",null,guest,200);
        call("POST","/admin/orders/"+no+"/check-in",Map.of("reason","重复核对入住"),adminToken,200);
        assertEquals(List.of("CREATE","DEMO_PAY","CHECK_IN"),orderActions(no));
        var event=call("GET","/admin/orders/"+no,null,adminToken,200).path("data").path("events").get(2);
        assertEquals("USER",event.path("actorType").asText());
        assertEquals(Long.toString(AuthService.id(user)),event.path("actorId").asText());
        assertNotEquals(other,event.path("actorId").asText());
        stock(0,2);
    }

    @Test void orderLookupPlansUseSelectiveIndexesOnSyntheticOrders(){
        // 同一连接上的临时表复制迁移后的实际列、约束和索引，不写入业务表。
        baseTx.executeWithoutResult(status->{
            db.execute("CREATE TEMPORARY TABLE queue_plan_fixture LIKE booking_order");
            try {
                db.update("""
                    INSERT INTO queue_plan_fixture(order_no,user_id,client_request_id,request_hash,order_type,
                      ticket_product_id,room_type_id,use_date,check_in,check_out,quantity,amount_cents,product_snapshot,
                      contact_name,contact_phone_cipher,phone_key_version,contact_phone_last4,status,expires_at,
                      cancel_deadline,confirmed_at,cancelled_at,refund_attempt,refund_requested_at,created_at,updated_at)
                    WITH RECURSIVE nums(n) AS (SELECT 0 UNION ALL SELECT n+1 FROM nums WHERE n<99),
                      sample AS (SELECT a.n*100+b.n i FROM nums a CROSS JOIN nums b),
                      fixture AS (SELECT i,MOD(i,2)=0 hotel,MOD(i,500)=0 refund,MOD(i,10)=0 cancelled,
                           DATE_ADD('2032-01-01',INTERVAL MOD(i,365) DAY) d FROM sample)
                    SELECT CONCAT(IF(hotel,'H','T'),LPAD(LOWER(HEX(i)),32,'0')),1,LPAD(i,36,'0'),REPEAT('0',64),
                           IF(hotel,'HOTEL','TICKET'),IF(hotel,NULL,1),IF(hotel,1,NULL),
                           IF(hotel,NULL,d),IF(hotel,d,NULL),IF(hotel,DATE_ADD(d,INTERVAL 1 DAY),NULL),
                           1,5000,'{}','测试',X'00','v1','0000',IF(cancelled,'CANCELLED','CONFIRMED'),
                           NOW(),d,NOW(),IF(cancelled,NOW(),NULL),refund,IF(refund,NOW(),NULL),NOW(),NOW()
                    FROM fixture
                    """);
                assertEquals(10000,db.queryForObject("SELECT COUNT(*) FROM queue_plan_fixture",Integer.class));
                // 1000 笔已取消中只有 20 笔待审核，单按已取消状态过滤不足以定位退款队列。
                assertEquals(1000,db.queryForObject("SELECT COUNT(*) FROM queue_plan_fixture WHERE status='CANCELLED'",Integer.class));
                assertEquals(20,db.queryForObject("SELECT COUNT(*) FROM queue_plan_fixture WHERE refund_requested_at IS NOT NULL",Integer.class));
                assertLookup("ix_order_ticket_code","order_type='TICKET' AND RIGHT(order_no,10)=?","0000000001");
                assertLookup("ix_order_check_in","order_type='HOTEL' AND status='CONFIRMED' AND check_in=?","2032-02-03");
                assertLookup("ix_order_check_out","order_type='HOTEL' AND status='CONFIRMED' AND check_out=?","2032-02-04");
                assertLookup("ix_order_refund_queue","status='CANCELLED' AND payment_mode='DEMO' AND refunded_at IS NULL "
                    +"AND refund_rejected_at IS NULL AND refund_requested_at IS NOT NULL");
            } finally { db.execute("DROP TEMPORARY TABLE queue_plan_fixture"); }
        });
    }
    private void assertLookup(String index,String predicate,Object... args){
        var plan=db.queryForMap("EXPLAIN FORMAT=TRADITIONAL SELECT * FROM queue_plan_fixture WHERE "+predicate
                +" ORDER BY created_at DESC,id DESC LIMIT 10",args);
        assertEquals(index,plan.get("key"),plan::toString);
        assertTrue(((Number)plan.get("rows")).longValue()<500,plan::toString);
        assertTrue(db.queryForObject("SELECT COUNT(*) FROM queue_plan_fixture WHERE "+predicate,Long.class,args)>0);
    }

    @Test void overdueQueueIncludesBothOpenStatesAtNoonUntilManuallyHandled()throws Exception {
        String stayed=create(),missed=create();
        long owner=AuthService.id(user);
        orders.act(stayed,owner,null,"DEMO_PAY",null);
        orders.act(missed,owner,null,"DEMO_PAY",null);
        assertEquals(Long.toString(room),orders.detail(stayed,owner).get("roomTypeId"));
        var mine=call("GET","/me/orders?keyword=山海客栈&includeCounts=true",null,tokens.get(0),200).path("data");
        assertEquals(2,mine.path("total").asInt());
        assertEquals(2,mine.path("counts").path("pendingHotel").asInt());
        doReturn(date.atTime(18,0)).when(clock).now();
        orders.act(stayed,owner,null,"CHECK_IN",null);
        String query="/admin/orders?overdue=true&type=HOTEL&userId="+owner;
        doReturn(date.plusDays(3).atTime(11,59,59)).when(clock).now();
        assertEquals(0,call("GET",query,null,adminToken,200).path("data").path("total").asInt());
        doReturn(date.plusDays(3).atTime(12,0)).when(clock).now();
        assertEquals(2,call("GET",query,null,adminToken,200).path("data").path("total").asInt());
        var overview=call("GET","/admin/stats/overview?startDate="+date+"&endDate="+date,null,adminToken,200).path("data");
        assertEquals(2,overview.at("/tasks/overdue").asInt(-1));
        assertEquals(1,overview.at("/tasks/checkOut").asInt(-1));
        assertEquals(1,overview.at("/rates/hotel/numerator").asInt(-1));
        assertEquals(2,overview.at("/rates/hotel/denominator").asInt(-1));
        assertEquals(1,call("GET",query+"&status=CHECKED_IN",null,adminToken,200).path("data").path("total").asInt());
        call("GET",query,null,tokens.get(0),403);
        call("GET","/admin/orders?overdue=true&type=TICKET",null,adminToken,400);
        doReturn(date.plusDays(4).atTime(8,0)).when(clock).now();
        assertEquals(2,call("GET",query,null,adminToken,200).path("data").path("total").asInt());
        call("POST","/admin/orders/"+stayed+"/complete",Map.of("reason","登记离店"),adminToken,200);
        call("POST","/admin/orders/"+missed+"/no-show",Map.of("reason","核对未入住"),adminToken,200);
        assertEquals(0,call("GET",query,null,adminToken,200).path("data").path("total").asInt());
    }

    @Test void afterCheckoutConfirmedHotelCanCloseAsNoShowWithoutLosingPayment()throws Exception {
        String no=create(),path="/admin/orders/"+no;
        var reason=Map.of("reason","演示未入住核验");
        orders.act(no,AuthService.id(user),null,"DEMO_PAY",null);
        doReturn(date.plusDays(3).atStartOfDay()).when(clock).now();
        assertEquals("DEADLINE_PASSED",call("POST",path+"/check-in",reason,adminToken,409).path("code").asText());
        assertEquals("DEADLINE_PASSED",call("POST",path+"/no-show",reason,adminToken,409).path("code").asText());
        doReturn(date.plusDays(3).atTime(12,0)).when(clock).now();
        call("POST",path+"/complete",reason,adminToken,409);
        var closed=call("POST",path+"/no-show",reason,adminToken,200).path("data");
        assertEquals("NO_SHOW",closed.path("status").asText());
        assertEquals("NONE",closed.path("refundStatus").asText());
        assertFalse(closed.path("checkedInAt").isTextual());
        call("POST",path+"/no-show",reason,adminToken,200);
        assertEquals(List.of("CREATE","DEMO_PAY","NO_SHOW"),orderActions(no));
        assertEquals(no,call("GET","/admin/orders?type=HOTEL&status=NO_SHOW",null,adminToken,200)
            .path("data").path("items").get(0).path("orderNo").asText());
        stock(0,2);
    }

    private List<String> orderActions(String number) {
        return db.queryForList("SELECT e.action FROM order_event e JOIN booking_order o ON o.id=e.order_id WHERE o.order_no=? ORDER BY e.id",String.class,number);
    }
    @Test void concurrentOverlappingThreeNightBookingsNeverPartiallyOversell()throws Exception{db.update("UPDATE room_inventory SET total_count=5 WHERE room_type_id=? AND stay_date=?",room,date.plusDays(1));var identities=new ArrayList<Map<String,Object>>();for(int i=0;i<20;i++)identities.add(addUser());var start=new CountDownLatch(1);var pool=Executors.newFixedThreadPool(20);var futures=new ArrayList<Future<String>>();try{for(var identity:identities)futures.add(pool.submit(()->{start.await();try{orders.create(input(UUID.randomUUID().toString(),date,date.plusDays(3),1,6000),identity);return "OK";}catch(Problem p){return p.code;}}));start.countDown();int ok=0,shortage=0;for(var f:futures){String result=f.get(20,TimeUnit.SECONDS);if(result.equals("OK"))ok++;else if(result.equals("STOCK_INSUFFICIENT"))shortage++;else fail(result);}assertEquals(5,ok);assertEquals(15,shortage);stock(5,0);}finally{pool.shutdownNow();}}
    @Test void concurrentSameKeyDifferentStayHasOneWinner()throws Exception{String key=UUID.randomUUID().toString();var start=new CountDownLatch(1);var pool=Executors.newFixedThreadPool(8);var futures=new ArrayList<Future<String>>();try{for(int i=0;i<8;i++){final int offset=i%2;futures.add(pool.submit(()->{start.await();try{return orders.create(input(key,date.plusDays(offset),date.plusDays(offset+2),1,offset==0?3000:5000),user).orderNo();}catch(Problem p){return p.code;}}));}start.countDown();var results=new ArrayList<String>();for(var f:futures)results.add(f.get(20,TimeUnit.SECONDS));assertEquals(4,results.stream().filter("IDEMPOTENCY_CONFLICT"::equals).count());assertEquals(1,results.stream().filter(v->v.startsWith("H")).distinct().count());assertEquals(1,count("SELECT COUNT(*) FROM booking_order WHERE user_id=?",AuthService.id(user)));assertEquals(2,count("SELECT SUM(held_count) FROM room_inventory WHERE room_type_id=?",room));}finally{pool.shutdownNow();}}
    @Test void eventFailureRollsBackAllNightsAndAllowsSameKeyRetry(){doThrow(new IllegalStateException("M3 injected after all stock writes")).when(journal).write(anyLong(),nullable(String.class),anyString(),eq("CREATE"),anyString(),nullable(Long.class),nullable(String.class),any());var in=input();assertThrows(IllegalStateException.class,()->orders.create(in,user));stock(0,0);assertEquals(0,count("SELECT COUNT(*) FROM booking_order WHERE user_id=?",AuthService.id(user)));reset(journal);assertTrue(orders.create(in,user).created());}
    @Test void laterStockAndAdminAuditFailuresRollbackEarlierNights(){String no=create();db.update("UPDATE room_inventory SET held_count=0 WHERE room_type_id=? AND stay_date=?",room,date.plusDays(1));assertThrows(IllegalStateException.class,()->orders.act(no,AuthService.id(user),null,"DEMO_PAY",null));assertEquals(2,count("SELECT held_count FROM room_inventory WHERE room_type_id=? AND stay_date=?",room,date));assertEquals(0,count("SELECT sold_count FROM room_inventory WHERE room_type_id=? AND stay_date=?",room,date));state(no,"PENDING_PAYMENT");db.update("UPDATE room_inventory SET held_count=2 WHERE room_type_id=? AND stay_date=?",room,date.plusDays(1));orders.act(no,AuthService.id(user),null,"DEMO_PAY",null);doThrow(new IllegalStateException("M3 audit injection")).when(audit).write(eq(admin),eq("ORDER_CANCEL"),anyString(),anyString(),any(),any(),any());assertThrows(IllegalStateException.class,()->orders.act(no,null,admin,"CANCEL","演示取消"));stock(0,2);state(no,"CONFIRMED");}
    @Test void multiNightExpiryCommitsBeforeErrorAndIsReentrant(){String no=create();doReturn(now.plusMinutes(15)).when(clock).now();code("ORDER_EXPIRED",()->orders.act(no,AuthService.id(user),null,"CANCEL",null));assertFalse(orders.expireOne(no));assertFalse(orders.expireOne(no));stock(0,0);state(no,"EXPIRED");assertEquals(1,count("SELECT COUNT(*) FROM order_event e JOIN booking_order o ON o.id=e.order_id WHERE o.order_no=? AND action='EXPIRE'",no));}
    @Test void calendarBatchVersionConflictAndMixedHoldSoldFloorAreAtomic(){String held=create(),sold=create();orders.act(sold,AuthService.id(user),null,"DEMO_PAY",null);var cal=hotels.calendar(room,date,date.plusDays(2),true);int v=((Number)cal.get(0).get("version")).intValue();code("STATE_CONFLICT",()->hotels.writeCalendar(room,new TicketService.CalendarWrite(List.of(day(date,1000,3,v))),admin));code("VERSION_CONFLICT",()->hotels.writeCalendar(room,new TicketService.CalendarWrite(List.of(day(date,999,20,v),day(date.plusDays(1),999,20,1))),admin));assertEquals(1000,count("SELECT price_cents FROM room_inventory WHERE room_type_id=? AND stay_date=?",room,date));stock(2,2);code("INVALID_ARGUMENT",()->hotels.writeCalendar(room,new TicketService.CalendarWrite(List.of(day(now.toLocalDate().minusDays(1),1,1,null))),admin));}
    @Test void hiddenAndDisabledProductsBlockNewButKeepSnapshotsProcessable(){String no=create();db.update("UPDATE hotel SET status='HIDDEN',name='更名' WHERE id=?",hotel);db.update("UPDATE room_type SET status='DISABLED',name='更改房型' WHERE id=?",room);code("NOT_FOUND",()->orders.create(input(),user));var snap=orders.detail(no,AuthService.id(user));assertEquals("演示山海客栈",snap.get("resourceName"));assertNull(snap.get("coverUrl"));orders.act(no,AuthService.id(user),null,"DEMO_PAY",null);orders.act(no,AuthService.id(user),null,"CANCEL",null);stock(0,0);long other=newHotel("其他酒店");int v=((Number)hotels.room(room).get("version")).intValue();code("STATE_CONFLICT",()->hotels.saveRoom(Long.toString(room),roomWrite(other,"更换酒店",v),admin));}
    @Test void publicVisibilityScenicFilterAndVersionedHotelEditing(){long draft=newHotel("未发布酒店");code("NOT_FOUND",()->hotels.detail(draft,null));assertEquals(1L,((Number)hotels.list(1,10,"","福州",Long.toString(scenic),"",null).get("total")).longValue());hotels.saveHotel(Long.toString(hotel),hotelWrite("更新酒店",2),admin);code("VERSION_CONFLICT",()->hotels.saveHotel(Long.toString(hotel),hotelWrite("旧版酒店",2),admin));hotels.saveRoom(Long.toString(room),new HotelService.RoomWrite(Long.toString(hotel),"演示双床房","两床",2,"设施",null,"DISABLED",1),admin);assertTrue(((List<?>)hotels.detail(hotel,null).get("roomTypes")).isEmpty());}
    @Test void hotelAndRoomMediaHonorVisibilityAndRetainPrivateReferences()throws Exception{long roomAsset=upload();hotels.saveRoom(Long.toString(room),new HotelService.RoomWrite(Long.toString(hotel),"演示双床房","双床",2,"设施",Long.toString(roomAsset),"ENABLED",1),admin);var roomUrl=media.link(roomAsset,"PUBLIC_ROOM",0,room);mvc.perform(get(roomUrl)).andExpect(org.springframework.test.web.servlet.result.MockMvcResultMatchers.status().isOk());MDC.put("requestId",prefix);hotels.status(hotel,new HotelService.HotelStatus("HIDDEN",2),admin);mvc.perform(get(roomUrl)).andExpect(org.springframework.test.web.servlet.result.MockMvcResultMatchers.status().isNotFound());db.update("UPDATE file_asset SET created_at=DATE_SUB(NOW(),INTERVAL 25 HOUR) WHERE id=?",roomAsset);assertFalse(cleanup.cleanOne(roomAsset,Api.now().minusHours(24)));}
    @Test void disabledUserCannotCreateAfterSharedLockSerializes()throws Exception{var pool=Executors.newSingleThreadExecutor();try{final Future<?>[] future=new Future<?>[1];baseTx.execute(status->{db.queryForList("SELECT id FROM app_user WHERE id=? FOR UPDATE",AuthService.id(user));future[0]=pool.submit(()->code("ACCOUNT_DISABLED",()->orders.create(input(),user)));db.update("UPDATE app_user SET status='DISABLED' WHERE id=?",AuthService.id(user));return null;});future[0].get(10,TimeUnit.SECONDS);stock(0,0);}finally{pool.shutdownNow();}}
    @Test void roomPointLockUsesCompositeUniqueIndex(){var plan=db.queryForMap("EXPLAIN FORMAT=TRADITIONAL SELECT * FROM room_inventory WHERE room_type_id=? AND stay_date=? FOR UPDATE",room,date);assertEquals("uk_room_day",plan.get("key"),plan.toString());}
    @Test void nextStayUsesMatchingPublishedHotelsAndCompleteConsecutiveNights()throws Exception{
        long gap=Long.parseLong(hotels.saveRoom(null,roomWrite(hotel,"缺夜",null),admin).get("id").toString());
        hotels.writeCalendar(gap,new TicketService.CalendarWrite(List.of(day(date.minusDays(1),0,5,null),day(date.plusDays(2),0,5,null))),admin);
        long cheaper=Long.parseLong(hotels.saveRoom(null,roomWrite(hotel,"同日较低价",null),admin).get("id").toString());
        hotels.writeCalendar(cheaper,new TicketService.CalendarWrite(List.of(day(date,500,5,null),day(date.plusDays(1),600,5,null))),admin);
        long later=Long.parseLong(hotels.saveRoom(null,roomWrite(hotel,"更晚零元",null),admin).get("id").toString());
        hotels.writeCalendar(later,new TicketService.CalendarWrite(List.of(day(date.plusDays(2),0,5,null),day(date.plusDays(3),0,5,null))),admin);
        long draft=newHotel("演示草稿酒店"), otherCity=newHotel("演示外地酒店");
        hotels.status(otherCity,new HotelService.HotelStatus("PUBLISHED",1),admin);
        db.update("UPDATE hotel SET city='厦门' WHERE id=?",otherCity);
        for(long parent:List.of(draft,otherCity)){
            long earlier=Long.parseLong(hotels.saveRoom(null,roomWrite(parent,"较早房型",null),admin).get("id").toString());
            hotels.writeCalendar(earlier,new TicketService.CalendarWrite(List.of(day(date.minusDays(1),0,5,null),day(date,0,5,null))),admin);
        }
        String filters="&quantity=2&city=福州&scenicId="+scenic+"&keyword=演示";
        String base="/hotels/next-stay?checkIn=";
        var result=call("GET",base+date.minusDays(1)+"&checkOut="+date.plusDays(1)+filters,null,null,200).path("data");
        assertEquals("SUGGESTED",result.path("status").asText());
        var suggested=result.path("suggestion");
        assertEquals(date.toString(),suggested.path("checkIn").asText());
        assertEquals(date.plusDays(2).toString(),suggested.path("checkOut").asText());
        assertEquals(2,suggested.path("quantity").asInt());
        assertEquals(2,suggested.path("nightCount").asInt());
        assertEquals(2200,suggested.path("amountCents").asInt());
        assertEquals("CURRENT_AVAILABLE",call("GET",base+date+"&checkOut="+date.plusDays(2)+filters,null,null,200).path("data").path("status").asText());
        db.update("UPDATE room_inventory SET held_count=2,sold_count=2 WHERE room_type_id=? AND stay_date=?",cheaper,date);
        assertEquals(6000,call("GET",base+date.minusDays(1)+"&checkOut="+date.plusDays(1)+filters,null,null,200).path("data").path("suggestion").path("amountCents").asInt());
        assertEquals("UNAVAILABLE",call("GET",base+date.minusDays(1)+"&checkOut="+date.plusDays(1)+"&quantity=2&scenicId="+(scenic+1)+"&keyword=这个名称不匹配",null,null,200).path("data").path("status").asText());
    }
    @Test void nextStayRespectsCutoffAndTheOneNightWindowEnd()throws Exception{
        var today=now.toLocalDate();
        var last=today.plusDays(89);
        hotels.writeCalendar(room,new TicketService.CalendarWrite(List.of(day(today,500,5,null),day(last,0,5,null))),admin);
        doReturn(today.atTime(14,0)).when(clock).now();
        String path="/hotels/next-stay?quantity=5&scenicId="+scenic+"&checkIn="+today;
        var result=call("GET",path+"&checkOut="+today.plusDays(1),null,null,200).path("data");
        assertEquals("CURRENT_AVAILABLE",result.path("status").asText());
        db.update("UPDATE room_inventory SET sale_status='CLOSED' WHERE room_type_id=? AND stay_date=?",room,today);
        result=call("GET",path+"&checkOut="+today.plusDays(1),null,null,200).path("data");
        assertEquals(date.toString(),result.path("suggestion").path("checkIn").asText());
        db.update("UPDATE room_inventory SET sale_status='CLOSED' WHERE room_type_id=? AND stay_date BETWEEN ? AND ?",room,date,date.plusDays(3));
        result=call("GET",path+"&checkOut="+today.plusDays(1),null,null,200).path("data");
        assertEquals("SUGGESTED",result.path("status").asText());
        assertEquals(last.toString(),result.path("suggestion").path("checkIn").asText());
        assertEquals(last.plusDays(1).toString(),result.path("suggestion").path("checkOut").asText());
        assertEquals(0,result.path("suggestion").path("amountCents").asInt());
        assertEquals("UNAVAILABLE",call("GET",path+"&checkOut="+today.plusDays(2),null,null,200).path("data").path("status").asText());
        call("GET",path+"&checkOut="+today.plusDays(15),null,null,400);
    }
    JsonNode call(String method,String path,Object body,String token,int expected)throws Exception{
        var builder=org.springframework.test.web.servlet.request.MockMvcRequestBuilders.request(org.springframework.http.HttpMethod.valueOf(method),"/api/v1"+path);
        if(token!=null)builder.header("Authorization","Bearer "+token);if(body!=null)builder.contentType(MediaType.APPLICATION_JSON).content(json.writeValueAsBytes(body));
        var result=mvc.perform(builder).andReturn();assertEquals(expected,result.getResponse().getStatus(),result.getResponse().getContentAsString());return json.readTree(result.getResponse().getContentAsByteArray());
    }
    @Test void allThirteenHotelHttpRoutesExecuteWithAuthenticationFirst()throws Exception{
        for(var path:List.of("/admin/hotels?page=bad","/admin/hotels/bad","/admin/room-types?page=bad","/admin/room-types/bad/calendar?startDate=bad&endDate=bad")){assertEquals("UNAUTHENTICATED",call("GET",path,null,null,401).path("code").asText());call("GET",path,null,tokens.get(0),403);}
        for(var path:List.of("/admin/hotels","/admin/room-types"))call("POST",path,Map.of(),null,401);
        for(var path:List.of("/admin/hotels/bad","/admin/room-types/bad","/admin/room-types/bad/calendar"))call("PUT",path,Map.of(),null,401);
        call("PATCH","/admin/hotels/bad/status",Map.of(),null,401);
        call("GET","/hotels?scenicId="+scenic,null,null,200);call("GET","/hotels/"+hotel,null,null,200);call("GET","/room-types/"+room+"/availability?checkIn="+date+"&checkOut="+date.plusDays(3)+"&quantity=2",null,null,200);
        call("GET","/admin/hotels",null,adminToken,200);call("GET","/admin/hotels/"+hotel,null,adminToken,200);
        var h=call("POST","/admin/hotels",hotelWrite("HTTP演示酒店",null),adminToken,201).path("data");long hId=h.path("id").asLong();hotelsCreated.add(hId);assertEquals("DRAFT",h.path("status").asText());
        call("PUT","/admin/hotels/"+hId,hotelWrite("HTTP更新酒店",1),adminToken,200);call("PATCH","/admin/hotels/"+hId+"/status",new HotelService.HotelStatus("PUBLISHED",2),adminToken,200);
        var r=call("POST","/admin/room-types",roomWrite(hId,"HTTP演示房型",null),adminToken,201).path("data");long rId=r.path("id").asLong();
        call("GET","/admin/room-types?hotelId="+hId,null,adminToken,200);call("PUT","/admin/room-types/"+rId,roomWrite(hId,"HTTP更新房型",1),adminToken,200);
        call("GET","/admin/room-types/"+rId+"/calendar?startDate="+date+"&endDate="+date,null,adminToken,200);
        call("PUT","/admin/room-types/"+rId+"/calendar",new TicketService.CalendarWrite(List.of(day(date,500,5,null))),adminToken,200);
        assertEquals(1000,call("GET","/room-types/"+rId+"/availability?checkIn="+date+"&checkOut="+date.plusDays(1)+"&quantity=2",null,null,200).path("data").path("amountCents").asInt());
    }
    @Test void hotelOrderHttpHasHotelDatesStrictFieldsAndCrossUserIsolation()throws Exception{
        var created=call("POST","/orders",input(),tokens.get(0),201).path("data");String no=created.path("orderNo").asText();assertEquals(3,created.path("inventoryLines").size());assertEquals(3,created.path("nightCount").asInt());assertFalse(created.has("useDate"));
        var list=call("GET","/me/orders?type=HOTEL",null,tokens.get(0),200).path("data").path("items");assertEquals(1,list.size());assertFalse(list.get(0).has("contactPhone"));assertEquals("*******1234",list.get(0).path("contactPhoneMasked").asText());
        addUser();call("GET","/me/orders/"+no,null,tokens.get(1),404);call("GET","/me/orders?type=HOTEL",null,adminToken,403);
        var bad=json.convertValue(input(),new com.fasterxml.jackson.core.type.TypeReference<Map<String,Object>>(){});bad.put("status","CONFIRMED");call("POST","/orders",bad,tokens.get(0),400);bad.remove("status");bad.put("ticketProductId","1");bad.put("useDate",date.toString());call("POST","/orders",bad,tokens.get(0),400);
        call("POST","/me/orders/"+no+"/demo-pay",null,tokens.get(0),200);call("POST","/me/orders/"+no+"/cancel",Map.of("reason","虚构酒店取消"),tokens.get(0),200);stock(0,0);
    }
    @Test void fourteenNightsFiveRoomsCreateFourteenAtomicLines(){var days=new ArrayList<TicketService.DayWrite>();for(int i=0;i<14;i++)days.add(day(date.plusDays(i),100,20,i<4?1:null));hotels.writeCalendar(room,new TicketService.CalendarWrite(days),admin);String no=orders.create(input(UUID.randomUUID().toString(),date,date.plusDays(14),5,7000),user).orderNo();assertEquals(14,((List<?>)orders.detail(no,AuthService.id(user)).get("inventoryLines")).size());assertEquals(70,count("SELECT SUM(held_count) FROM room_inventory WHERE room_type_id=?",room));orders.act(no,AuthService.id(user),null,"CANCEL",null);assertEquals(0,count("SELECT SUM(held_count) FROM room_inventory WHERE room_type_id=?",room));}
    @Test void wrongImagePurposeAndOwnerCannotBindHotelOrRoom(){db.update("UPDATE file_asset SET purpose='AVATAR' WHERE id=?",asset);try{code("INVALID_ARGUMENT",()->hotels.saveHotel(Long.toString(hotel),hotelWrite("用途不符",2),admin));code("INVALID_ARGUMENT",()->hotels.saveRoom(Long.toString(room),new HotelService.RoomWrite(Long.toString(hotel),"床型","两床",2,"设施",Long.toString(asset),"ENABLED",1),admin));}finally{db.update("UPDATE file_asset SET purpose='RESOURCE_IMAGE' WHERE id=?",asset);}long other=db.queryForObject("SELECT id FROM admin_user WHERE id<>? ORDER BY id LIMIT 1",Long.class,admin);db.update("UPDATE file_asset SET owner_admin_id=? WHERE id=?",other,asset);try{code("INVALID_ARGUMENT",()->hotels.saveHotel(Long.toString(hotel),hotelWrite("归属不符",2),admin));}finally{db.update("UPDATE file_asset SET owner_admin_id=? WHERE id=?",admin,asset);}}

}
