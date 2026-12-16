package cn.fujian.tourism.booking;

import cn.fujian.tourism.auth.AuthService;
import cn.fujian.tourism.catalog.CatalogService;
import cn.fujian.tourism.common.*;
import cn.fujian.tourism.media.MediaService;
import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.ObjectMapper;
import jakarta.validation.constraints.*;
import java.nio.charset.StandardCharsets;
import java.time.*;
import java.util.*;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import static cn.fujian.tourism.booking.TicketService.*;

@Service
public class OrderService {
    private static final Set<String> ORDER_STATUSES=Set.of("PENDING_PAYMENT","CONFIRMED","CHECKED_IN","COMPLETED","NO_SHOW","CANCELLED","EXPIRED","UNUSED");
    private static final Set<String> ORDER_ACTIONS=Set.of("DEMO_PAY","CANCEL","CHECK_IN","COMPLETE","NO_SHOW");
    private static final String HOTEL_CANCEL_POLICY="演示住宿：未入住时可在入住日次日 00:00 前取消。已模拟支付的订单取消后，预订人可提交模拟退款申请。";
    private static final String TICKET_CANCEL_POLICY="演示门票：使用日 00:00 前可取消。已模拟支付的订单取消后，预订人可提交模拟退款申请。";
    private final JdbcTemplate db;private final BookingTransactions tx;private final TicketService tickets;private final CatalogService catalog;
    private final ObjectMapper json;private final BusinessClock clock;private final PhoneCipher phones;private final Audit audit;private final OrderCovers covers;private final boolean demo;
    private final HotelService hotels;private final OrderJournal journal;private final int holdMinutes,maxQuantity;
    public OrderService(JdbcTemplate db,BookingTransactions tx,TicketService tickets,CatalogService catalog,ObjectMapper json,BusinessClock clock,PhoneCipher phones,Audit audit,MediaService media,OrderJournal journal,HotelService hotels,@Value("${app.demo-payment-enabled:false}") boolean demo,@Value("${app.booking-hold-minutes:15}") int holdMinutes,@Value("${app.booking-max-quantity:5}") int maxQuantity){this.db=db;this.tx=tx;this.tickets=tickets;this.catalog=catalog;this.json=json;this.clock=clock;this.phones=phones;this.audit=audit;this.covers=new OrderCovers(db,json,media);this.demo=demo;this.journal=journal;this.hotels=hotels;this.holdMinutes=holdMinutes;this.maxQuantity=maxQuantity;if(holdMinutes<1||holdMinutes>60||maxQuantity<1||maxQuantity>5)throw new IllegalArgumentException("预订配置超出支持范围");}
    public record OrderCreate(
        @NotBlank @Pattern(regexp="(?i)[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}") String clientRequestId,
        @NotBlank @Pattern(regexp="TICKET|HOTEL") String orderType,
        String ticketProductId,LocalDate useDate,String roomTypeId,LocalDate checkIn,LocalDate checkOut,
        @NotNull @Min(1) @Max(5) Integer quantity,@NotBlank @Size(max=32) String contactName,
        @NotBlank @Pattern(regexp="1[3-9][0-9]{9}") String contactPhone,@NotNull @Min(0) @Max(7000000000L) Long expectedAmountCents){}
    public record CancelWrite(@Size(max=255) String reason){}
    public record AdminActionWrite(@NotBlank @Size(max=255) String reason){}
    public record RefundRequestWrite(@NotBlank @Size(max=255) String reason,@Min(0) Integer attempt){}
    public record RefundReviewWrite(@NotBlank @Size(max=255) String reason,@NotNull @Min(1) Integer attempt){}
    public record Created(String orderNo,boolean created){}
    private static Problem conflict(String message){return new Problem(409,"STATE_CONFLICT",message);}
    private static Problem expired(){return new Problem(409,"ORDER_EXPIRED","订单已过支付截止，库存占用已释放");}
    private String encode(Object value){try{return json.writeValueAsString(value);}catch(Exception e){throw new IllegalStateException(e);}}
    private Map<String,Object> snapshot(Map<String,Object> row){try{return json.readValue(row.get("product_snapshot").toString(),new TypeReference<LinkedHashMap<String,Object>>(){});}catch(Exception e){throw new IllegalStateException(e);}}
    private static LocalDateTime time(Object value){return value instanceof LocalDateTime t?t:((java.sql.Timestamp)value).toLocalDateTime();}
    private String hash(OrderCreate in){
        var fields="HOTEL".equals(in.orderType())?Arrays.asList(in.orderType(),Long.toString(CatalogService.id(in.roomTypeId())),in.checkIn().toString(),in.checkOut().toString(),in.quantity(),in.contactName().trim(),in.contactPhone(),in.expectedAmountCents()):Arrays.asList(in.orderType(),Long.toString(CatalogService.id(in.ticketProductId())),in.useDate().toString(),in.quantity(),in.contactName().trim(),in.contactPhone(),in.expectedAmountCents());
        return AuthService.sha(encode(fields).getBytes(StandardCharsets.UTF_8));
    }
    private static boolean isHotel(Map<String,Object> row){return "HOTEL".equals(row.get("order_type"));}
    private static boolean isDemo(Map<String,Object> row){return "DEMO".equals(row.get("payment_mode"));}
    private static LocalDateTime hotelCompletionAt(Map<String,Object> row){return day(row.get("check_out")).atTime(12,0);}
    private static LocalDateTime ticketEndsAt(Map<String,Object> row){return day(row.get("use_date")).plusDays(1).atStartOfDay();}
    private static boolean inTicketUseWindow(Map<String,Object> row,LocalDateTime now){return day(row.get("use_date")).equals(now.toLocalDate());}
    private static boolean inCheckInWindow(Map<String,Object> row,LocalDateTime now) {
        var today=now.toLocalDate();
        return !today.isBefore(day(row.get("check_in"))) && today.isBefore(day(row.get("check_out")));
    }
    private static String refundStatus(Map<String,Object> row) {
        if(!isDemo(row) || !"CANCELLED".equals(row.get("status")) || row.get("confirmed_at")==null || row.get("cancelled_at")==null) return "NONE";
        if(!isHotel(row) && !time(row.get("cancelled_at")).isBefore(time(row.get("cancel_deadline")))) return "NONE";
        if(row.get("refunded_at")!=null) return "REFUNDED";
        if(row.get("refund_rejected_at")!=null) return "REJECTED";
        return row.get("refund_requested_at")==null?"NOT_REQUESTED":"PENDING";
    }
    private static Problem refundVersionConflict(long currentAttempt) {
        return new Problem(409,"VERSION_CONFLICT","退款申请已更新，请刷新订单后重试",Map.of("currentAttempt",currentAttempt));
    }
    private static String reason(String supplied,boolean required) {
        String value=supplied==null?null:supplied.trim();
        if(value!=null&&(value.length()>255||value.chars().anyMatch(Character::isISOControl)))throw Problem.invalid("操作原因不正确");
        if(required&&(value==null||value.isEmpty()))throw Problem.invalid("请填写操作原因");
        return value;
    }
    private String refundEventReason(long id,String action,long attempt) {
        if(attempt==0)return null;
        var rows=db.queryForList("SELECT reason FROM order_event WHERE order_id=? AND action=? AND refund_attempt=?",String.class,id,action,attempt);
        return rows.isEmpty()?null:rows.get(0);
    }
    private void enabledUser(Map<String,Object> identity){
        long user=AuthService.id(identity);var account=one(db.queryForList("SELECT status FROM app_user WHERE id=? FOR SHARE",user));
        if(!"ENABLED".equals(account.get("status")))throw new Problem(403,"ACCOUNT_DISABLED","账号已停用");
        if(db.queryForObject("SELECT COUNT(*) FROM auth_session WHERE id=? AND user_id=? AND subject_type='USER' AND revoked_at IS NULL AND expires_at>?",Integer.class,identity.get("session_id"),user,Api.now())==0)throw new Problem(401,"UNAUTHENTICATED","请重新登录");
    }
    private Created replay(long user,String request,String hash){var rows=db.queryForList("SELECT order_no,request_hash FROM booking_order WHERE user_id=? AND client_request_id=?",user,request);if(rows.isEmpty())return null;if(!hash.equals(rows.get(0).get("request_hash")))throw new Problem(409,"IDEMPOTENCY_CONFLICT","同一请求号的预订内容不一致");return new Created(rows.get(0).get("order_no").toString(),false);}
    public Created create(OrderCreate in,Map<String,Object> identity){
        if("HOTEL".equals(in.orderType()))return createHotel(in,identity);
        if(!"TICKET".equals(in.orderType()))throw Problem.invalid("订单类型不正确");
        if(in.ticketProductId()==null||in.useDate()==null||in.roomTypeId()!=null||in.checkIn()!=null||in.checkOut()!=null)throw Problem.invalid("门票预订字段组合不正确");
        if(in.contactName().trim().isEmpty()||in.contactName().chars().anyMatch(Character::isISOControl))throw Problem.invalid("请填写有效联系人姓名");
        if(in.quantity()>maxQuantity)throw Problem.invalid("购买数量超过当前单次上限");
        long user=AuthService.id(identity),productId=CatalogService.id(in.ticketProductId());String key=in.clientRequestId().toLowerCase(Locale.ROOT),hash=hash(in);
        try {return tx.run(()->{
            enabledUser(identity);var prior=replay(user,key,hash);if(prior!=null)return prior;
            var observed=tickets.product(productId);long scenicId=number(observed,"scenic_id");var scenic=tickets.parent(scenicId,true);var product=tickets.lockProduct(productId,scenicId);
            if(!"PUBLISHED".equals(scenic.get("status"))||!"ENABLED".equals(product.get("status")))throw Problem.missing();
            var stockRows=db.queryForList("SELECT * FROM ticket_inventory WHERE ticket_product_id=? AND use_date=? FOR UPDATE",productId,in.useDate());
            // 取得库存锁后重读幂等键，先处理已成功提交的同号请求，再判断库存。
            prior=replay(user,key,hash);if(prior!=null)return prior;
            var now=clock.now();tickets.window(in.useDate());var deadline=in.useDate().atStartOfDay();if(!now.isBefore(deadline))throw new Problem(409,"DEADLINE_PASSED","已超过该日期的门票预订截止");
            if(stockRows.isEmpty())throw insufficient(in.useDate());var stock=stockRows.get(0);
            if(!"OPEN".equals(stock.get("sale_status"))||number(stock,"total_count")-number(stock,"held_count")-number(stock,"sold_count")<in.quantity())throw insufficient(in.useDate());
            long amount=Math.multiplyExact(number(stock,"price_cents"),in.quantity());
            if(amount!=in.expectedAmountCents())throw new Problem(409,"PRICE_CHANGED","价格已变化，请重新查看并确认",Map.of("currentAmountCents",amount,"priceLines",List.of(Map.of("date",in.useDate().toString(),"unitPriceCents",stock.get("price_cents"),"quantity",in.quantity(),"subtotalCents",amount))));
            String orderNo="T"+UUID.randomUUID().toString().replace("-","");
            var snapshot=Map.of("resourceName",scenic.get("name"),"productName",product.get("name"),"address",scenic.get("address"),"coverAssetId",scenic.get("cover_asset_id").toString(),"unitLabel","份","cancelPolicyText",TICKET_CANCEL_POLICY,"scenicId",Long.toString(scenicId));
            var expiry=now.plusMinutes(holdMinutes).isBefore(deadline)?now.plusMinutes(holdMinutes):deadline;byte[] cipher=phones.encrypt(in.contactPhone(),orderNo,user);var stamp=now.withNano(0);
            long orderId=catalog.insert("INSERT INTO booking_order(order_no,user_id,client_request_id,request_hash,order_type,ticket_product_id,use_date,quantity,amount_cents,product_snapshot,contact_name,contact_phone_cipher,phone_key_version,contact_phone_last4,expires_at,cancel_deadline,created_at,updated_at) VALUES (?,?,?,?,'TICKET',?,?,?,?,?,?,?,'v1',?,?,?,?,?)",Arrays.asList(orderNo,user,key,hash,productId,in.useDate(),in.quantity(),amount,encode(snapshot),in.contactName().trim(),cipher,in.contactPhone().substring(7),expiry.withNano(0),deadline,stamp,stamp));
            db.update("UPDATE ticket_inventory SET held_count=held_count+?,updated_at=?,version=version+1 WHERE id=?",in.quantity(),stamp,stock.get("id"));
            db.update("INSERT INTO order_inventory(order_id,ticket_inventory_id,inventory_date,quantity,unit_price_cents,created_at,updated_at) VALUES (?,?,?,?,?,?,?)",orderId,stock.get("id"),in.useDate(),in.quantity(),stock.get("price_cents"),stamp,stamp);
            event(orderId,null,"PENDING_PAYMENT","CREATE","USER",user,null,stamp);return new Created(orderNo,true);
        });}catch(DuplicateKeyException race){var prior=replay(user,key,hash);if(prior!=null)return prior;throw race;}
    }
    private Created createHotel(OrderCreate in,Map<String,Object> identity){
        if(in.roomTypeId()==null||in.checkIn()==null||in.checkOut()==null||in.ticketProductId()!=null||in.useDate()!=null)throw Problem.invalid("酒店预订字段组合不正确");
        if(in.contactName().trim().isEmpty()||in.contactName().chars().anyMatch(Character::isISOControl))throw Problem.invalid("请填写有效联系人姓名");
        if(in.quantity()>maxQuantity)throw Problem.invalid("预订间数超过当前上限");
        long user=AuthService.id(identity),roomId=CatalogService.id(in.roomTypeId());String key=in.clientRequestId().toLowerCase(Locale.ROOT),hash=hash(in);
        try{return tx.run(()->{
            enabledUser(identity);var prior=replay(user,key,hash);if(prior!=null)return prior;
            var observed=hotels.room(roomId);long hotelId=number(observed,"hotel_id");var hotel=hotels.hotel(hotelId,true);var room=hotels.lockRoom(roomId,hotelId);
            if(!"PUBLISHED".equals(hotel.get("status"))||!"ENABLED".equals(room.get("status")))throw Problem.missing();
            hotels.stay(in.checkIn(),in.checkOut(),in.quantity());var stocks=new ArrayList<Map<String,Object>>();var missing=new ArrayList<String>();
            // 对每个住宿日执行唯一键点查，严格按日期升序取得全部房量锁；离店日不参与。
            for(var d=in.checkIn();d.isBefore(in.checkOut());d=d.plusDays(1)){
                var rows=db.queryForList("SELECT * FROM room_inventory WHERE room_type_id=? AND stay_date=? FOR UPDATE",roomId,d);
                if(rows.isEmpty()){missing.add(d.toString());continue;}var stock=rows.get(0);stocks.add(stock);
                if(!"OPEN".equals(stock.get("sale_status"))||number(stock,"total_count")-number(stock,"held_count")-number(stock,"sold_count")<in.quantity())missing.add(d.toString());
            }
            prior=replay(user,key,hash);if(prior!=null)return prior;
            var now=clock.now();hotels.stay(in.checkIn(),in.checkOut(),in.quantity());var deadline=HotelService.arrivalDeadline(in.checkIn());if(!now.isBefore(deadline))throw new Problem(409,"DEADLINE_PASSED","已超过当日住宿预订截止时间");
            if(!missing.isEmpty())throw new Problem(409,"STOCK_INSUFFICIENT","部分住宿日期可售房间不足",Map.of("unavailableDates",missing));
            long amount=0;var priceLines=new ArrayList<Map<String,Object>>();for(var stock:stocks){long subtotal=Math.multiplyExact(number(stock,"price_cents"),in.quantity());amount=Math.addExact(amount,subtotal);priceLines.add(Map.of("date",stock.get("stay_date").toString(),"unitPriceCents",stock.get("price_cents"),"quantity",in.quantity(),"subtotalCents",subtotal));}
            if(amount!=in.expectedAmountCents())throw new Problem(409,"PRICE_CHANGED","住宿价格已变化，请重新查看并确认",Map.of("currentAmountCents",amount,"priceLines",priceLines));
            String orderNo="H"+UUID.randomUUID().toString().replace("-","");Object cover=room.get("cover_asset_id")==null?hotel.get("cover_asset_id"):room.get("cover_asset_id");
            var snap=new LinkedHashMap<String,Object>();snap.put("resourceName",hotel.get("name"));snap.put("productName",room.get("name"));snap.put("address",hotel.get("address"));snap.put("coverAssetId",cover.toString());snap.put("hotelId",Long.toString(hotelId));snap.put("roomTypeId",Long.toString(roomId));snap.put("coverScope",room.get("cover_asset_id")==null?"PUBLIC_HOTEL":"PUBLIC_ROOM");snap.put("unitLabel","间");snap.put("bedDescription",room.get("bed_description"));snap.put("maxGuests",room.get("max_guests"));snap.put("facilities",room.get("facilities"));snap.put("cancelPolicyText",HOTEL_CANCEL_POLICY);
            var expiry=now.plusMinutes(holdMinutes).isBefore(deadline)?now.plusMinutes(holdMinutes):deadline;var stamp=now.withNano(0);var cipher=phones.encrypt(in.contactPhone(),orderNo,user);
            long id=catalog.insert("INSERT INTO booking_order(order_no,user_id,client_request_id,request_hash,order_type,room_type_id,check_in,check_out,quantity,amount_cents,product_snapshot,contact_name,contact_phone_cipher,phone_key_version,contact_phone_last4,expires_at,cancel_deadline,created_at,updated_at) VALUES (?,?,?,?,'HOTEL',?,?,?,?,?,?,?,?,'v1',?,?,?,?,?)",Arrays.asList(orderNo,user,key,hash,roomId,in.checkIn(),in.checkOut(),in.quantity(),amount,encode(snap),in.contactName().trim(),cipher,in.contactPhone().substring(7),expiry.withNano(0),deadline,stamp,stamp));
            for(var stock:stocks){db.update("UPDATE room_inventory SET held_count=held_count+?,updated_at=?,version=version+1 WHERE id=?",in.quantity(),stamp,stock.get("id"));db.update("INSERT INTO order_inventory(order_id,room_inventory_id,inventory_date,quantity,unit_price_cents,created_at,updated_at) VALUES (?,?,?,?,?,?,?)",id,stock.get("id"),stock.get("stay_date"),in.quantity(),stock.get("price_cents"),stamp,stamp);}
            event(id,null,"PENDING_PAYMENT","CREATE","USER",user,null,stamp);return new Created(orderNo,true);
        });}catch(DuplicateKeyException race){var prior=replay(user,key,hash);if(prior!=null)return prior;throw race;}
    }
    private Problem insufficient(LocalDate date){return new Problem(409,"STOCK_INSUFFICIENT","所选日期可售门票不足",Map.of("unavailableDates",List.of(date.toString())));}
    private Map<String,Object> order(String number,Long user,boolean lock){if(number==null||!number.matches("[A-Za-z0-9-]{1,40}"))throw Problem.invalid("订单编号不正确");return one(db.queryForList("SELECT * FROM booking_order WHERE order_no=?"+(user==null?"":" AND user_id=?")+(lock?" FOR UPDATE":""),user==null?new Object[]{number}:new Object[]{number,user}));}
    public Map<String,Object> detail(String number,Long user){return tx.run(()->view(order(number,user,true),true,user==null));}
    public Map<String,Object> adminDetail(String number,long admin,boolean revealPhone){
        return tx.run(()->{
            var row=order(number,null,true);
            var result=view(row,true,true);
            if(revealPhone){
                result.put("contactPhone",contactPhone(row));
                audit.write(admin,"ORDER_PHONE_VIEW","ORDER",number,null,null,"管理员主动查看联系电话");
            }
            return result;
        });
    }
    private String contactPhone(Map<String,Object> row){
        return phones.decrypt((byte[])row.get("contact_phone_cipher"),row.get("phone_key_version").toString(),row.get("order_no").toString(),number(row,"user_id"));
    }
    private Map<String,Object> actions(Map<String,Object> row,boolean admin) {
        var now=clock.now();
        String state=row.get("status").toString();
        boolean pending=state.equals("PENDING_PAYMENT")&&now.isBefore(time(row.get("expires_at")));
        boolean confirmed=state.equals("CONFIRMED");
        boolean hotel=isHotel(row);
        var actions=new LinkedHashMap<String,Object>();
        actions.put("demoPay",!admin&&demo&&pending);
        actions.put("cancel",pending||confirmed&&now.isBefore(time(row.get("cancel_deadline"))));
        if(hotel) actions.put("checkIn",confirmed&&inCheckInWindow(row,now));
        String refund=refundStatus(row);
        if(admin) {
            boolean canReview=demo&&refund.equals("PENDING");
            actions.put("refund",canReview);
            actions.put("rejectRefund",canReview);
            if(hotel) {
                boolean pastCompletionCutoff=!now.isBefore(hotelCompletionAt(row));
                actions.put("complete",state.equals("CHECKED_IN")&&pastCompletionCutoff);
                actions.put("noShow",confirmed&&pastCompletionCutoff);
            } else actions.put("complete",confirmed&&inTicketUseWindow(row,now));
        } else actions.put("requestRefund",demo&&(refund.equals("NOT_REQUESTED")||refund.equals("REJECTED")));
        return actions;
    }
    private Map<String,Object> view(Map<String,Object> row,boolean detail,boolean admin){
        var snap=snapshot(row);
        return view(row,detail,admin,snap,covers.links(List.of(snap)).get(0));
    }
    private Map<String,Object> view(Map<String,Object> row,boolean detail,boolean admin,Map<String,Object> snap,String cover){
        var out=new LinkedHashMap<String,Object>();long id=number(row,"id");
        out.put("orderNo",row.get("order_no"));out.put("orderType",row.get("order_type"));out.put("resourceName",snap.get("resourceName"));out.put("productName",snap.get("productName"));out.put("coverUrl",cover);
        out.put("quantity",row.get("quantity"));out.put("amountCents",row.get("amount_cents"));out.put("status",row.get("status"));out.put("paymentMode",row.get("payment_mode"));
        if(isHotel(row)) {
            out.put("checkIn",row.get("check_in").toString());out.put("checkOut",row.get("check_out").toString());
            out.put("nightCount",java.time.temporal.ChronoUnit.DAYS.between(day(row.get("check_in")),day(row.get("check_out"))));
            out.put("checkedInAt",Api.date(row.get("checked_in_at")));
            out.put("noShowAt",Api.date(row.get("no_show_at")));
        } else {
            out.put("useDate",row.get("use_date").toString());
            out.put("unusedAt",Api.date(row.get("unused_at")));
        }
        String refund=refundStatus(row);
        long attempt=number(row,"refund_attempt");
        out.put("confirmedAt",Api.date(row.get("confirmed_at")));
        out.put("refundStatus",refund);
        out.put("refundAttempt",attempt);
        out.put("refundRequestedAt",Api.date(row.get("refund_requested_at")));
        out.put("refundRejectedAt",Api.date(row.get("refund_rejected_at")));
        out.put("refundedAt",Api.date(row.get("refunded_at")));
        out.put("refundedAmountCents",refund.equals("REFUNDED")?row.get("amount_cents"):null);
        if(detail) {
            out.put("refundRequestReason",refundEventReason(id,"REFUND_REQUEST",attempt));
            out.put("refundRejectionReason",refund.equals("REJECTED")?refundEventReason(id,"REFUND_REJECT",attempt):null);
        }
        out.put("contactPhoneMasked","*******"+row.get("contact_phone_last4"));out.put("allowedActions",actions(row,admin));out.put("createdAt",Api.date(row.get("created_at")));out.put("expiresAt",Api.date(row.get("expires_at")));
        if(admin)out.put("userId",row.get("user_id").toString());
        if(detail&&!admin) {
            if(isHotel(row))out.put("roomTypeId",row.get("room_type_id").toString());
            else out.put("ticketProductId",row.get("ticket_product_id").toString());
        }
        if(detail){out.put("productSnapshot",snap);out.put("contactName",row.get("contact_name"));if(!admin)out.put("contactPhone",contactPhone(row));out.put("cancelReason",row.get("cancel_reason"));for(String field:List.of("cancel_deadline","confirmed_at","cancelled_at","completed_at","expired_at"))out.put(switch(field){case "cancel_deadline"->"cancelDeadline";case "confirmed_at"->"confirmedAt";case "cancelled_at"->"cancelledAt";case "completed_at"->"completedAt";default->"expiredAt";},Api.date(row.get(field)));
            out.put("inventoryLines",db.queryForList("SELECT * FROM order_inventory WHERE order_id=? ORDER BY inventory_date",id).stream().map(line->Map.of("date",line.get("inventory_date").toString(),"quantity",line.get("quantity"),"unitPriceCents",line.get("unit_price_cents"),"subtotalCents",number(line,"quantity")*number(line,"unit_price_cents"),"state",line.get("state"))).toList());
            if(admin)out.put("events",db.queryForList("SELECT * FROM order_event WHERE order_id=? ORDER BY created_at,id",id).stream().map(e->{var v=new LinkedHashMap<String,Object>();v.put("action",e.get("action"));v.put("fromStatus",e.get("from_status"));v.put("toStatus",e.get("to_status"));v.put("actorType",e.get("actor_type"));v.put("actorId",e.get("actor_id")==null?null:e.get("actor_id").toString());v.put("reason",e.get("reason"));v.put("refundAttempt",e.get("refund_attempt"));v.put("createdAt",Api.date(e.get("created_at")));return v;}).toList());
        }return out;
    }
    public Map<String,Object> list(Long user,int page,int size,String type,String status,String orderNo,String userId,LocalDate start,LocalDate end){
        return list(user,page,size,type,status,orderNo,userId,start,end,"");
    }
    public Map<String,Object> list(Long user,int page,int size,String type,String status,String orderNo,String userId,LocalDate start,LocalDate end,String requestId){
        return list(user,page,size,type,status,orderNo,userId,start,end,requestId,"");
    }
    public Map<String,Object> list(Long user,int page,int size,String type,String status,String orderNo,String userId,LocalDate start,LocalDate end,String requestId,String refundFilter){
        return list(user,page,size,type,status,orderNo,userId,start,end,requestId,refundFilter,null,"START");
    }
    public Map<String,Object> list(Long user,int page,int size,String type,String status,String orderNo,String userId,LocalDate start,LocalDate end,String requestId,String refundFilter,LocalDate serviceDate,String dateKind){
        return list(user,page,size,type,status,orderNo,userId,start,end,requestId,refundFilter,serviceDate,dateKind,
                new ListOptions("",false,false));
    }

    public record ListOptions(String keyword,boolean includeCounts,boolean overdue) {}

    // 角标按本人全部订单计算，与点击后列表使用相同的状态口径。
    private Map<String,Object> myCounts(long user) {
        return db.queryForMap("""
            SELECT COUNT(CASE WHEN status='PENDING_PAYMENT' THEN 1 END) pendingPayment,
                   COUNT(CASE WHEN order_type='TICKET' AND status='CONFIRMED' THEN 1 END) pendingTicket,
                   COUNT(CASE WHEN order_type='HOTEL' AND status='CONFIRMED' THEN 1 END) pendingHotel,
                   COUNT(CASE WHEN payment_mode='DEMO' AND status='CANCELLED' AND confirmed_at IS NOT NULL
                       AND (order_type='HOTEL' OR cancelled_at<cancel_deadline) AND refund_requested_at IS NOT NULL
                       AND refund_rejected_at IS NULL AND refunded_at IS NULL THEN 1 END) pendingRefund
            FROM booking_order WHERE user_id=?
            """,user);
    }

    public Map<String,Object> list(Long user,int page,int size,String type,String status,String orderNo,String userId,
            LocalDate start,LocalDate end,String requestId,String refundFilter,LocalDate serviceDate,String dateKind,ListOptions options){
        if(page<1||page>100000||size<1||size>50||!type.isEmpty()&&!Set.of("TICKET","HOTEL").contains(type)||!status.isEmpty()&&!ORDER_STATUSES.contains(status)||orderNo.length()>40)throw Problem.invalid("订单查询条件不正确");
        if(start!=null&&end!=null&&end.isBefore(start))throw Problem.invalid("结束日期须不早于开始日期");String where=" WHERE 1=1";var args=new ArrayList<Object>();
        if(user!=null){where+=" AND user_id=?";args.add(user);}else if(!userId.isEmpty()){where+=" AND user_id=?";args.add(CatalogService.id(userId));}
        if(!requestId.isEmpty()){
            if(user==null || !requestId.matches("(?i)[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}"))throw Problem.invalid("预订请求号格式无效");
            where+=" AND client_request_id=?";args.add(requestId.toLowerCase(Locale.ROOT));
        }
        if(!type.isEmpty()){where+=" AND order_type=?";args.add(type);}if(!status.isEmpty()){where+=" AND status=?";args.add(status);}if(!orderNo.isEmpty()){
            if(user==null && orderNo.matches("[a-fA-F0-9]{10}")){
                where+=" AND order_type='TICKET' AND RIGHT(order_no,10)=?";
                args.add(orderNo.toLowerCase(Locale.ROOT));
            }else{where+=" AND order_no=?";args.add(orderNo);}
        }if(start!=null){where+=" AND created_at>=?";args.add(start.atStartOfDay());}if(end!=null){where+=" AND created_at<?";args.add(end.plusDays(1).atStartOfDay());}
        if(!options.keyword().isEmpty()){
            String keyword=options.keyword();
            if(user==null||keyword.codePointCount(0,keyword.length())>64||keyword.codePoints().anyMatch(Character::isISOControl))
                throw Problem.invalid("订单关键词最多64个字符，不能包含控制字符");
            // LOCATE 对 %、_ 等输入按字面值查询。只检索订单编号与下单时的名称快照。
            where+="""
                 AND (LOCATE(LOWER(?),LOWER(CONVERT(order_no USING utf8mb4)))>0
                     OR LOCATE(LOWER(?),LOWER(product_snapshot->>'$.resourceName'))>0
                     OR LOCATE(LOWER(?),LOWER(product_snapshot->>'$.productName'))>0)
                """;
            args.addAll(Collections.nCopies(3,keyword));
        }
        if(options.overdue()){
            if(user!=null||"TICKET".equals(type))throw Problem.invalid("逾期待处理仅适用于后台住宿订单");
            LocalDateTime instant=clock.now();
            LocalDate cutoff=instant.toLocalDate();
            if(instant.toLocalTime().isBefore(LocalTime.NOON))cutoff=cutoff.minusDays(1);
            where+=" AND order_type='HOTEL' AND status IN ('CONFIRMED','CHECKED_IN') AND check_out<=?";
            args.add(cutoff);
        }
        if(!Set.of("START","CHECK_OUT").contains(dateKind))throw Problem.invalid("预订日期类型无效");
        if(serviceDate!=null){
            if(dateKind.equals("CHECK_OUT")){
                where+=" AND order_type='HOTEL' AND check_out=?";
                args.add(serviceDate);
            }else if("HOTEL".equals(type) || "TICKET".equals(type)){
                where+="HOTEL".equals(type)?" AND check_in=?":" AND use_date=?";
                args.add(serviceDate);
            }else{
                where+=" AND ((order_type='TICKET' AND use_date=?) OR (order_type='HOTEL' AND check_in=?))";
                args.add(serviceDate);args.add(serviceDate);
            }
        }
        if(!refundFilter.isEmpty()) {
            where+=" AND payment_mode='DEMO' AND status='CANCELLED' AND confirmed_at IS NOT NULL AND cancelled_at IS NOT NULL"
                +" AND (order_type='HOTEL' OR cancelled_at<cancel_deadline)";
            where+=switch(refundFilter){
                case "NOT_REQUESTED"->" AND refund_requested_at IS NULL AND refunded_at IS NULL";
                case "PENDING"->" AND refund_requested_at IS NOT NULL AND refund_rejected_at IS NULL AND refunded_at IS NULL";
                case "REJECTED"->" AND refund_rejected_at IS NOT NULL AND refunded_at IS NULL";
                case "REFUNDED"->" AND refunded_at IS NOT NULL";
                default->throw Problem.invalid("退款状态不正确");
            };
        }
        long total=db.queryForObject("SELECT COUNT(*) FROM booking_order"+where,Long.class,args.toArray());
        args.add(size);args.add((page-1)*size);
        var rows=db.queryForList("SELECT * FROM booking_order"+where+" ORDER BY created_at DESC,id DESC LIMIT ? OFFSET ?",args.toArray());
        var snapshots=rows.stream().map(this::snapshot).toList();
        var links=covers.links(snapshots);
        var items=new ArrayList<Map<String,Object>>();
        for(int i=0;i<rows.size();i++)items.add(view(rows.get(i),false,user==null,snapshots.get(i),links.get(i)));
        var result=new LinkedHashMap<String,Object>(Map.of("items",items,"total",total,"page",page,"size",size));
        if(!requestId.isEmpty())result.put("clientRequestId",requestId);
        if(user!=null&&options.includeCounts())result.put("counts",myCounts(user));
        return result;
    }
    public Map<String,Object> requestRefund(String orderNo,long user,String suppliedReason,Integer observedAttempt) {
        String description=reason(suppliedReason,true);
        if(observedAttempt!=null&&observedAttempt<0)throw Problem.invalid("退款申请编号不正确");
        long expectedAttempt=observedAttempt==null?0:observedAttempt;
        return tx.run(()->{
            var row=order(orderNo,user,true);
            String status=refundStatus(row);
            if(!demo||!isDemo(row))throw conflict("当前环境未开放模拟退款申请");
            if(status.equals("NONE"))throw conflict("订单须已模拟支付并在取消期限内取消，才能申请退款");
            long id=number(row,"id"),currentAttempt=number(row,"refund_attempt");
            if(expectedAttempt!=currentAttempt) {
                // A retry of a committed request returns its current state even if an administrator has reviewed it.
                if(currentAttempt==expectedAttempt+1&&description.equals(refundEventReason(id,"REFUND_REQUEST",currentAttempt)))
                    return view(row,true,false);
                throw refundVersionConflict(currentAttempt);
            }
            if(!status.equals("NOT_REQUESTED")&&!status.equals("REJECTED"))throw conflict("当前订单不可申请模拟退款");
            long nextAttempt=currentAttempt+1;
            var stamp=clock.now().withNano(0);
            db.update("UPDATE booking_order SET refund_attempt=?,refund_requested_at=?,refund_rejected_at=NULL,updated_at=?,version=version+1 WHERE id=?",nextAttempt,stamp,stamp,id);
            journal.write(id,"CANCELLED","CANCELLED","REFUND_REQUEST","USER",user,description,stamp,nextAttempt);
            return view(order(orderNo,user,false),true,false);
        });
    }
    public Map<String,Object> reviewRefund(String orderNo,long admin,String suppliedReason,int attempt,boolean approve) {
        String description=reason(suppliedReason,true);
        if(attempt<1)throw Problem.invalid("退款申请编号不正确");
        return tx.run(()->{
            var row=order(orderNo,null,true);
            String status=refundStatus(row);
            if(!demo||!isDemo(row))throw conflict("当前环境未开放模拟退款审核");
            if(status.equals("NONE")||status.equals("NOT_REQUESTED"))throw conflict("请等待预订人提交模拟退款申请");
            long currentAttempt=number(row,"refund_attempt");
            if(attempt!=currentAttempt)throw refundVersionConflict(currentAttempt);
            String outcome=approve?"REFUNDED":"REJECTED";
            if(status.equals(outcome))return view(row,true,true);
            if(!status.equals("PENDING"))throw conflict("该退款申请已审核，请刷新订单");

            var stamp=clock.now().withNano(0);
            String field=approve?"refunded_at":"refund_rejected_at";
            String action=approve?"DEMO_REFUND":"REFUND_REJECT";
            long id=number(row,"id");
            db.update("UPDATE booking_order SET "+field+"=?,updated_at=?,version=version+1 WHERE id=?",stamp,stamp,id);
            journal.write(id,"CANCELLED","CANCELLED",action,"ADMIN",admin,description,stamp,currentAttempt);
            var updated=order(orderNo,null,false);
            audit.write(admin,"ORDER_"+action,"ORDER",orderNo,orderSummary(row),orderSummary(updated),description);
            return view(updated,true,true);
        });
    }
    private static Map<String,Object> orderSummary(Map<String,Object> row) {
        return Map.of("status",row.get("status"),"refundStatus",refundStatus(row),"refundAttempt",number(row,"refund_attempt"));
    }
    public Map<String,Object> act(String number,Long user,Long admin,String action,String suppliedReason){
        if(!ORDER_ACTIONS.contains(action))throw Problem.invalid("订单动作不正确");
        String reason=reason(suppliedReason,admin!=null);
        String finalReason=action.equals("CANCEL")&&(reason==null||reason.isEmpty())?"用户取消":reason;
        Object result=tx.run(()->{
            var row=order(number,user,true);
            String state=row.get("status").toString();
            var now=clock.now();
            long id=number(row,"id");
            boolean hotel=isHotel(row);
            if(action.equals("NO_SHOW")&&(admin==null||!hotel))throw conflict("此操作仅适用于管理员处理住宿订单");
            if(action.equals("CHECK_IN")&&(!hotel||(user==null)==(admin==null)))throw conflict("此操作仅适用于预订人或管理员处理住宿订单");
            if(action.equals("DEMO_PAY")&&(!demo||!isDemo(row)))throw conflict("当前环境未开放模拟支付");
            boolean alreadyApplied=switch(action) {
                case "DEMO_PAY"->Set.of("CONFIRMED","CHECKED_IN","COMPLETED","NO_SHOW","UNUSED").contains(state);
                case "CANCEL"->state.equals("CANCELLED");
                case "CHECK_IN"->row.get("checked_in_at")!=null;
                case "COMPLETE"->admin!=null&&state.equals("COMPLETED");
                case "NO_SHOW"->state.equals("NO_SHOW");
                default->false;
            };
            if(alreadyApplied)return view(row,true,admin!=null);
            if(state.equals("EXPIRED"))return expired();
            if(state.equals("PENDING_PAYMENT")&&!now.isBefore(time(row.get("expires_at")))){expireLocked(row,now);return expired();}
            String target,field;
            switch(action){
                case "DEMO_PAY"->{if(!state.equals("PENDING_PAYMENT"))throw conflict("当前订单不可模拟支付");target="CONFIRMED";field="confirmed_at";moveStock(row,"SOLD",now);}
                case "CANCEL"->{if(!Set.of("PENDING_PAYMENT","CONFIRMED").contains(state))throw conflict("当前订单不可取消");if(state.equals("CONFIRMED")&&!now.isBefore(time(row.get("cancel_deadline"))))throw new Problem(409,"DEADLINE_PASSED","已超过订单取消截止");target="CANCELLED";field="cancelled_at";moveStock(row,"RELEASED",now);}
                case "CHECK_IN"->{
                    if(!state.equals("CONFIRMED"))throw conflict("只有已确认的住宿订单可以办理入住");
                    if(!inCheckInWindow(row,now))throw new Problem(409,"DEADLINE_PASSED","只能在所订住宿日期内办理入住");
                    target="CHECKED_IN";field="checked_in_at";
                }
                case "COMPLETE"->{
                    if(admin==null)throw conflict("此操作仅适用于管理员");
                    if(hotel) {
                        if(!state.equals("CHECKED_IN"))throw conflict("请先办理入住，再完成住宿订单");
                        if(now.isBefore(hotelCompletionAt(row)))throw new Problem(409,"DEADLINE_PASSED","尚未到达订单可完成时点");
                    } else {
                        if(state.equals("UNUSED")||state.equals("CONFIRMED")&&!inTicketUseWindow(row,now))
                            throw new Problem(409,"DEADLINE_PASSED","只能在门票使用日当天确认使用");
                        if(!state.equals("CONFIRMED"))throw conflict("只有已确认的门票订单可以确认使用");
                    }
                    target="COMPLETED";field="completed_at";
                }
                case "NO_SHOW"->{
                    if(!state.equals("CONFIRMED"))throw conflict("只有已确认且尚未入住的住宿订单可标记未入住");
                    if(now.isBefore(hotelCompletionAt(row)))throw new Problem(409,"DEADLINE_PASSED","离店日12:00起可标记未入住");
                    target="NO_SHOW";field="no_show_at";
                }
                default->throw Problem.invalid("订单动作不正确");
            }
            var stamp=now.withNano(0);
            db.update("UPDATE booking_order SET status=?,"+field+"=?,cancel_reason=CASE WHEN ?='CANCEL' THEN ? ELSE cancel_reason END,updated_at=?,version=version+1 WHERE id=?",target,stamp,action,finalReason,stamp,id);
            event(id,state,target,action,admin==null?"USER":"ADMIN",admin==null?user:admin,finalReason,stamp);
            var updated=order(number,user,false);
            if(admin!=null)audit.write(admin,"ORDER_"+action,"ORDER",number,orderSummary(row),orderSummary(updated),finalReason);
            return view(updated,true,admin!=null);
        });
        // Problem作为事务返回值：到期释放已经提交后，再产生409响应。
        if(result instanceof Problem problem)throw problem;
        @SuppressWarnings("unchecked") var map=(Map<String,Object>)result;return map;
    }
    private void moveStock(Map<String,Object> row,String target,LocalDateTime now){
        String expected=row.get("status").equals("PENDING_PAYMENT")?"HELD":"SOLD";String stockTable="HOTEL".equals(row.get("order_type"))?"room_inventory":"ticket_inventory",stockKey="HOTEL".equals(row.get("order_type"))?"room_inventory_id":"ticket_inventory_id";
        var lines=db.queryForList("SELECT * FROM order_inventory WHERE order_id=? ORDER BY inventory_date FOR UPDATE",row.get("id"));if(lines.isEmpty())throw new IllegalStateException("订单库存明细缺失");
        for(var line:lines){if(!expected.equals(line.get("state")))throw new IllegalStateException("订单与库存明细不一致");var stock=one(db.queryForList("SELECT * FROM "+stockTable+" WHERE id=? FOR UPDATE",line.get(stockKey)));long qty=number(line,"quantity");if(number(stock,expected.equals("HELD")?"held_count":"sold_count")<qty)throw new IllegalStateException("库存计数不一致");
            String delta=expected.equals("HELD")?target.equals("SOLD")?"held_count=held_count-?,sold_count=sold_count+?":"held_count=held_count-?":"sold_count=sold_count-?";var args=new ArrayList<Object>();args.add(qty);if(target.equals("SOLD"))args.add(qty);args.add(now.withNano(0));args.add(stock.get("id"));db.update("UPDATE "+stockTable+" SET "+delta+",updated_at=?,version=version+1 WHERE id=?",args.toArray());db.update("UPDATE order_inventory SET state=?,updated_at=?,version=version+1 WHERE id=?",target,now.withNano(0),line.get("id"));
        }
    }
    private void expireLocked(Map<String,Object> row,LocalDateTime now){moveStock(row,"RELEASED",now);db.update("UPDATE booking_order SET status='EXPIRED',expired_at=?,updated_at=?,version=version+1 WHERE id=?",now.withNano(0),now.withNano(0),row.get("id"));event(number(row,"id"),"PENDING_PAYMENT","EXPIRED","EXPIRE","SYSTEM",null,"支付截止已到",now.withNano(0));}
    public boolean expireOne(String number){return tx.run(()->{var row=order(number,null,true);var now=clock.now();if(!row.get("status").equals("PENDING_PAYMENT")||now.isBefore(time(row.get("expires_at"))))return false;expireLocked(row,now);return true;});}
    public boolean markUnusedOne(String number){
        return tx.run(()->{
            var row=order(number,null,true);
            if(isHotel(row)||!"CONFIRMED".equals(row.get("status")))return false;
            var now=clock.now();var end=ticketEndsAt(row);
            if(now.isBefore(end))return false;
            long id=number(row,"id");var stamp=now.withNano(0);
            db.update("UPDATE booking_order SET status='UNUSED',unused_at=?,updated_at=?,version=version+1 WHERE id=?",end,stamp,id);
            event(id,"CONFIRMED","UNUSED","MARK_UNUSED","SYSTEM",null,"超过使用日且未核销",stamp);
            return true;
        });
    }
    private void event(long id,String before,String after,String action,String actor,Long subject,String reason,LocalDateTime now){journal.write(id,before,after,action,actor,subject,reason,now);}
}
