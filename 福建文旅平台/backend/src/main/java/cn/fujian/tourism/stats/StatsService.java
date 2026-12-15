package cn.fujian.tourism.stats;

import cn.fujian.tourism.catalog.CatalogService;
import cn.fujian.tourism.common.*;
import cn.fujian.tourism.recommendation.RecommendationService;
import com.fasterxml.jackson.databind.*;
import java.time.*;
import java.time.temporal.ChronoUnit;
import java.util.*;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.*;

@Service
@Transactional(readOnly=true,isolation=Isolation.REPEATABLE_READ)
public class StatsService {
    private final JdbcTemplate db;private final BusinessClock clock;private final ObjectMapper json;
    public StatsService(JdbcTemplate db,BusinessClock clock,ObjectMapper json){this.db=db;this.clock=clock;this.json=json;}
    private record Range(LocalDate start,LocalDate end){LocalDateTime from(){return start.atStartOfDay();}LocalDateTime until(){return end.plusDays(1).atStartOfDay();}}
    private static Range range(String start,String end){
        try{
            if(!start.matches("\\d{4}-\\d{2}-\\d{2}") || !end.matches("\\d{4}-\\d{2}-\\d{2}"))throw new IllegalArgumentException();
            var a=LocalDate.parse(start);var b=LocalDate.parse(end);
            if(a.getYear()<1000 || b.getYear()>9998 || b.isBefore(a) || ChronoUnit.DAYS.between(a,b)>=366)throw new IllegalArgumentException();
            return new Range(a,b);
        }catch(RuntimeException error){throw Problem.invalid("日期须为有效的YYYY-MM-DD，起止区间为1至366天");}
    }
    public Map<String,Object> overview(String start,String end){
        var r=range(start,end);var out=new LinkedHashMap<String,Object>();out.put("startDate",start);out.put("endDate",end);out.put("paymentMode","DEMO");
        out.put("totalUserCount",count("SELECT COUNT(*) FROM app_user"));
        out.put("newUserCount",count("SELECT COUNT(*) FROM app_user WHERE created_at>=? AND created_at<?",r.from(),r.until()));
        out.put("createdOrderCount",count("SELECT COUNT(*) FROM booking_order WHERE created_at>=? AND created_at<?",r.from(),r.until()));
        out.putAll(numeric(db.queryForMap("""
            SELECT COUNT(*) AS refundedCount, COALESCE(SUM(amount_cents),0) AS refundedAmountCents
            FROM booking_order WHERE payment_mode='DEMO' AND refunded_at>=? AND refunded_at<?
            """,r.from(),r.until())));
        out.putAll(numeric(db.queryForMap("""
            SELECT COUNT(*) AS pendingRefundCount, COALESCE(SUM(amount_cents),0) AS pendingRefundAmountCents
            FROM booking_order WHERE payment_mode='DEMO' AND status='CANCELLED'
            AND refund_requested_at IS NOT NULL AND refunded_at IS NULL AND refund_rejected_at IS NULL
            """)));
        var now=clock.now();
        var today=now.toLocalDate();
        var alerts=inventoryAlerts(today);
        out.put("inventoryAlerts",alerts);
        out.put("tasks",Map.of(
            "ticket",count("SELECT COUNT(*) FROM booking_order WHERE order_type='TICKET' AND status='CONFIRMED' AND use_date=?",today),
            "checkIn",count("SELECT COUNT(*) FROM booking_order WHERE order_type='HOTEL' AND status='CONFIRMED' AND check_in=?",today),
            "checkOut",count("SELECT COUNT(*) FROM booking_order WHERE order_type='HOTEL' AND status='CHECKED_IN' AND check_out=?",today),
            "overdue",count("SELECT COUNT(*) FROM booking_order WHERE order_type='HOTEL' AND status IN ('CONFIRMED','CHECKED_IN') AND check_out<=?",
                now.toLocalTime().isBefore(LocalTime.NOON)?today.minusDays(1):today),
            "refund",out.get("pendingRefundCount"),
            "notes",count("SELECT COUNT(*) FROM travel_note WHERE status='PENDING'"),
            "inventory",alerts.size()));
        // 退款率按支付日归组，核销率与入住率按服务日归组，分母为零时交由前端展示空值。
        out.put("rates",Map.of(
            "refund",numeric(db.queryForMap("""
                SELECT COUNT(refunded_at) numerator,COUNT(*) denominator FROM booking_order
                WHERE payment_mode='DEMO' AND confirmed_at>=? AND confirmed_at<?
                """,r.from(),r.until())),
            "ticket",numeric(db.queryForMap("""
                SELECT COUNT(CASE WHEN status='COMPLETED' THEN 1 END) numerator,COUNT(*) denominator
                FROM booking_order WHERE order_type='TICKET' AND confirmed_at IS NOT NULL
                AND status<>'CANCELLED' AND use_date BETWEEN ? AND ?
                """,r.start(),r.end())),
            "hotel",numeric(db.queryForMap("""
                SELECT COUNT(checked_in_at) numerator,COUNT(*) denominator FROM booking_order
                WHERE order_type='HOTEL' AND confirmed_at IS NOT NULL
                AND status<>'CANCELLED' AND check_in BETWEEN ? AND ?
                """,r.start(),r.end()))));
        var confirmed=confirmTotals(r,"");out.put("confirmedOrderCount",confirmed.get("confirmedCount"));out.put("confirmedAmountCents",confirmed.get("confirmedAmountCents"));out.put("currentValidAmountCents",confirmed.get("currentValidAmountCents"));return out;
    }
    private List<Map<String,Object>> inventoryAlerts(LocalDate today) {
        // 售罄、主动关售均算已排期，不能把它们当作未配置日期自动开放。
        return db.queryForList("""
            SELECT 'tickets' kind,p.id productId,s.name resourceName,p.name productName,
              COUNT(i.id) configuredDays, SUM(CASE WHEN i.sale_status='OPEN' AND i.total_count>i.sold_count+i.held_count THEN 1 ELSE 0 END) availableDays
            FROM ticket_product p JOIN scenic_spot s ON s.id=p.scenic_id AND s.status='PUBLISHED'
            LEFT JOIN ticket_inventory i ON i.ticket_product_id=p.id AND i.use_date>? AND i.use_date<=?
            WHERE p.status='ENABLED' GROUP BY p.id,s.name,p.name HAVING availableDays<7
            UNION ALL
            SELECT 'room-types',r.id,h.name,r.name,COUNT(i.id),
              SUM(CASE WHEN i.sale_status='OPEN' AND i.total_count>i.sold_count+i.held_count THEN 1 ELSE 0 END)
            FROM room_type r JOIN hotel h ON h.id=r.hotel_id AND h.status='PUBLISHED'
            LEFT JOIN room_inventory i ON i.room_type_id=r.id AND i.stay_date>=? AND i.stay_date<?
            WHERE r.status='ENABLED' GROUP BY r.id,h.name,r.name HAVING SUM(CASE WHEN i.sale_status='OPEN' AND i.total_count>i.sold_count+i.held_count THEN 1 ELSE 0 END)<7
            ORDER BY availableDays,kind,productId
            """,today,today.plusDays(30),today,today.plusDays(30)).stream().map(row->{
                row.put("productId",row.get("productId").toString());
                return row;
            }).toList();
    }
    private Map<String,Object> confirmTotals(Range r,String type){
        var args=new ArrayList<Object>(List.of(r.from(),r.until()));if(!type.isEmpty())args.add(type);
        var row=db.queryForMap("SELECT COUNT(*) confirmedCount,COALESCE(SUM(amount_cents),0) confirmedAmountCents,COALESCE(SUM(CASE WHEN status IN ('CONFIRMED','CHECKED_IN','COMPLETED','NO_SHOW','UNUSED') THEN amount_cents ELSE 0 END),0) currentValidAmountCents FROM booking_order WHERE confirmed_at>=? AND confirmed_at<?"+(type.isEmpty()?"":" AND order_type=?"),args.toArray());return numeric(row);
    }
    public List<Map<String,Object>> orders(String start,String end,String type){
        var r=range(start,end);if(!type.isEmpty() && !Set.of("TICKET","HOTEL").contains(type))throw Problem.invalid("订单类型不正确");
        var args=new ArrayList<Object>(List.of(r.from(),r.until()));if(!type.isEmpty())args.add(type);
        String filter=type.isEmpty()?"":" AND order_type=?";
        var created=index(db.queryForList("SELECT DATE(created_at) day,COUNT(*) createdCount FROM booking_order WHERE created_at>=? AND created_at<?"+filter+" GROUP BY DATE(created_at)",args.toArray()));
        var confirmed=index(db.queryForList("SELECT DATE(confirmed_at) day,COUNT(*) confirmedCount,COALESCE(SUM(amount_cents),0) confirmedAmountCents,COALESCE(SUM(CASE WHEN status IN ('CONFIRMED','CHECKED_IN','COMPLETED','NO_SHOW','UNUSED') THEN amount_cents ELSE 0 END),0) currentValidAmountCents FROM booking_order WHERE confirmed_at>=? AND confirmed_at<?"+filter+" GROUP BY DATE(confirmed_at)",args.toArray()));
        var rows=new ArrayList<Map<String,Object>>();
        for(var day=r.start();!day.isAfter(r.end());day=day.plusDays(1)){
            var row=new LinkedHashMap<String,Object>();row.put("date",day.toString());row.put("createdCount",value(created,day,"createdCount"));for(String key:List.of("confirmedCount","confirmedAmountCents","currentValidAmountCents"))row.put(key,value(confirmed,day,key));rows.add(row);
        }return rows;
    }
    public List<Map<String,Object>> users(String start,String end){
        var r=range(start,end);var created=index(db.queryForList("SELECT DATE(created_at) day,COUNT(*) newUserCount FROM app_user WHERE created_at>=? AND created_at<? GROUP BY DATE(created_at)",r.from(),r.until()));
        var active=index(db.queryForList("SELECT DATE(created_at) day,COUNT(DISTINCT user_id) activeUserCount FROM user_behavior WHERE created_at>=? AND created_at<? AND dedupe_key IS NOT NULL AND user_id IS NOT NULL GROUP BY DATE(created_at)",r.from(),r.until()));
        var rows=new ArrayList<Map<String,Object>>();for(var day=r.start();!day.isAfter(r.end());day=day.plusDays(1))rows.add(Map.of("date",day.toString(),"newUserCount",value(created,day,"newUserCount"),"activeUserCount",value(active,day,"activeUserCount")));return rows;
    }
    public List<Map<String,Object>> hot(int days,int limit){
        if(days<1 || days>90 || limit<1 || limit>20)throw Problem.invalid("热度窗口为1至90天，数量为1至20");
        var end=clock.now();
        return db.queryForList("SELECT s.id,s.name,COALESCE(v.n,0) viewCount,COALESCE(f.n,0) favoriteCount FROM scenic_spot s LEFT JOIN (SELECT target_id,COUNT(*) n FROM user_behavior WHERE target_type='SPOT' AND dedupe_key IS NOT NULL AND created_at>=? AND created_at<? GROUP BY target_id) v ON v.target_id=s.id LEFT JOIN (SELECT scenic_id,COUNT(*) n FROM scenic_favorite GROUP BY scenic_id) f ON f.scenic_id=s.id WHERE s.status='PUBLISHED'",end.minusDays(days),end).stream().map(r->Map.<String,Object>of("spotId",r.get("id").toString(),"name",r.get("name"),"viewCount",((Number)r.get("viewCount")).longValue(),"favoriteCount",((Number)r.get("favoriteCount")).longValue(),"heatScore",RecommendationService.heat(((Number)r.get("viewCount")).longValue(),((Number)r.get("favoriteCount")).longValue())))
            .sorted(Comparator.<Map<String,Object>>comparingDouble(r->((Number)r.get("heatScore")).doubleValue()).reversed().thenComparingLong(r->Long.parseLong(r.get("spotId").toString()))).limit(limit).toList();
    }
    public Map<String,Object> logs(int page,int size,String admin,String action,String target,String start,String end){
        return logs(page,size,admin,action,target,start,end,"");
    }
    public Map<String,Object> logs(int page,int size,String admin,String action,String target,String start,String end,String orderNo){
        if(page<1 || page>100000 || size<1 || size>50)throw Problem.invalid("分页范围不正确");
        if(!action.isEmpty() && !action.matches("[A-Z_]{1,64}"))throw Problem.invalid("动作格式不正确");
        if(!target.isEmpty() && !target.matches("[A-Za-z_]{1,32}"))throw Problem.invalid("对象类型格式不正确");
        StringBuilder where=new StringBuilder(" WHERE 1=1");var args=new ArrayList<Object>();
        if(!orderNo.isEmpty()){
            if(!orderNo.matches("[TtHh][a-fA-F0-9]{32}"))throw Problem.invalid("请输入完整门票或住宿订单号");
            where.append(" AND target_type='ORDER' AND target_id=?");
            args.add(Character.toUpperCase(orderNo.charAt(0))+orderNo.substring(1).toLowerCase(Locale.ROOT));
        }
        if(!admin.isEmpty()){where.append(" AND admin_id=?");args.add(CatalogService.id(admin));}
        if(!action.isEmpty()){where.append(" AND action=?");args.add(action);}
        if(!target.isEmpty()){where.append(" AND target_type=?");args.add(target);}
        if(!start.isEmpty() || !end.isEmpty()){var r=range(start,end);where.append(" AND created_at>=? AND created_at<?");args.add(r.from());args.add(r.until());}
        long total=count("SELECT COUNT(*) FROM operation_log"+where,args.toArray());args.add(size);args.add((page-1)*size);
        var rows=db.queryForList("SELECT * FROM operation_log"+where+" ORDER BY created_at DESC,id DESC LIMIT ? OFFSET ?",args.toArray()).stream().map(r->{
            var row=new LinkedHashMap<String,Object>();row.put("id",r.get("id").toString());row.put("adminId",r.get("admin_id").toString());row.put("action",r.get("action"));row.put("targetType",r.get("target_type"));row.put("targetId",r.get("target_id"));row.put("beforeSummary",summary(r.get("before_summary")));row.put("afterSummary",summary(r.get("after_summary")));row.put("reason",mask(r.get("reason")));row.put("requestId",r.get("request_id"));row.put("createdAt",Api.date(r.get("created_at")));return row;
        }).toList();return Map.of("items",rows,"total",total,"page",page,"size",size);
    }
    // 读取侧只暴露业务摘要白名单，未来或历史日志意外包含凭证时也不向界面回传。
    private static final Set<String> SUMMARY_KEYS=Set.of("status","refundStatus","refundAttempt","version","name","title","scenicId","hotelId","assetId","dates","passwordChanged","sessionsRevoked");
    private Object summary(Object raw){
        if(raw==null)return null;
        try{var node=json.readTree(raw.toString());var safe=new LinkedHashMap<String,Object>();for(String key:SUMMARY_KEYS)if(node.has(key)){var value=node.get(key);if(value.isValueNode())safe.put(key,value.isTextual()?mask(value.asText()):json.convertValue(value,Object.class));else if(key.equals("dates") && value.isArray())safe.put(key,json.convertValue(value,List.class));}return safe;}
        catch(Exception invalid){return Map.of("unavailable",true);}
    }
    private static Object mask(Object text){return text==null?null:text.toString().replaceAll("(1[3-9]\\d)\\d{4}(\\d{4})","$1****$2");}
    private long count(String sql,Object... args){return db.queryForObject(sql,Long.class,args);}
    private static Map<String,Object> numeric(Map<String,Object> row){var out=new LinkedHashMap<String,Object>();row.forEach((key,value)->out.put(key,value instanceof Number?((Number)value).longValue():value));return out;}
    private static Map<String,Map<String,Object>> index(List<Map<String,Object>> rows){var map=new HashMap<String,Map<String,Object>>();for(var row:rows)map.put(row.get("day").toString(),row);return map;}
    private static long value(Map<String,Map<String,Object>> rows,LocalDate day,String key){return ((Number)rows.getOrDefault(day.toString(),Map.of()).getOrDefault(key,0L)).longValue();}
}
