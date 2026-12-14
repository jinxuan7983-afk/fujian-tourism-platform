package cn.fujian.tourism.booking;

import cn.fujian.tourism.catalog.CatalogService;
import cn.fujian.tourism.common.*;
import cn.fujian.tourism.media.MediaService;
import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.ObjectMapper;
import jakarta.validation.constraints.*;
import java.math.BigDecimal;
import java.time.*;
import java.time.temporal.ChronoUnit;
import java.util.*;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import static cn.fujian.tourism.booking.TicketService.*;

@Service
public class HotelService {
    private final JdbcTemplate db; private final CatalogService catalog; private final BookingTransactions tx;
    private final Audit audit; private final MediaService media; private final ObjectMapper json;
    private final BusinessClock clock; private final TicketService tickets;
    public HotelService(JdbcTemplate db,CatalogService catalog,BookingTransactions tx,Audit audit,MediaService media,ObjectMapper json,BusinessClock clock,TicketService tickets) {
        this.db=db;this.catalog=catalog;this.tx=tx;this.audit=audit;this.media=media;this.json=json;this.clock=clock;this.tickets=tickets;
    }
    public record HotelWrite(@NotBlank @Size(max=100) String name,@NotBlank @Size(max=32) String city,String scenicId,
        @NotBlank @Size(max=255) String address,@NotNull @DecimalMin("-90") @DecimalMax("90") @Digits(integer=3,fraction=6) BigDecimal latitude,
        @NotNull @DecimalMin("-180") @DecimalMax("180") @Digits(integer=3,fraction=6) BigDecimal longitude,
        @NotBlank @Size(max=10000) String description,@NotBlank String coverAssetId,@NotNull @Size(max=9) List<@NotBlank String> galleryAssetIds,@Min(1) Integer version) {}
    public record HotelStatus(@NotBlank @Pattern(regexp="PUBLISHED|HIDDEN") String status,@NotNull @Min(1) Integer version) {}
    public record RoomWrite(@NotBlank String hotelId,@NotBlank @Size(max=64) String name,@NotBlank @Size(max=100) String bedDescription,
        @NotNull @Min(1) @Max(20) Integer maxGuests,@NotBlank @Size(max=500) String facilities,String coverAssetId,
        @NotBlank @Pattern(regexp="ENABLED|DISABLED") String status,@Min(1) Integer version) {}
    private String encode(Object value){try{return json.writeValueAsString(value);}catch(Exception e){throw new IllegalStateException(e);}}
    private List<String> gallery(Object value){try{return json.readValue(value.toString(),new TypeReference<List<String>>(){});}catch(Exception e){throw new IllegalStateException(e);}}
    public Map<String,Object> hotel(long id,boolean lock){return one(db.queryForList("SELECT * FROM hotel WHERE id=?"+(lock?" FOR SHARE":""),id));}
    public Map<String,Object> room(long id){return one(db.queryForList("SELECT * FROM room_type WHERE id=?",id));}
    public Map<String,Object> lockRoom(long id,long hotel){var row=one(db.queryForList("SELECT * FROM room_type WHERE id=? FOR SHARE",id));if(number(row,"hotel_id")!=hotel)throw new Problem(409,"STATE_CONFLICT","房型归属已更新，请重新选择");return row;}
    private static void version(Map<String,Object> row,Integer version){if(version==null)throw Problem.invalid("编辑须提供version");if(number(row,"version")!=version)throw new Problem(409,"VERSION_CONFLICT","数据已更新，请重新加载",Map.of("currentVersion",row.get("version")));}
    private static Long optionalId(String value){return value==null||value.isBlank()?null:CatalogService.id(value);}
    private String image(long id,Long admin,String scope,long ref){return media.link(id,admin==null?scope:"PRIVATE",admin==null?0:admin,admin==null?ref:0);}
    private Map<String,Object> roomView(Map<String,Object> row,Long admin){
        var out=new LinkedHashMap<String,Object>();out.put("id",row.get("id").toString());out.put("hotelId",row.get("hotel_id").toString());
        out.put("name",row.get("name"));out.put("bedDescription",row.get("bed_description"));out.put("maxGuests",row.get("max_guests"));out.put("facilities",row.get("facilities"));out.put("status",row.get("status"));out.put("version",row.get("version"));
        out.put("coverUrl",row.get("cover_asset_id")==null?null:image(number(row,"cover_asset_id"),admin,"PUBLIC_ROOM",number(row,"id")));
        if(admin!=null)out.put("coverAssetId",row.get("cover_asset_id")==null?null:row.get("cover_asset_id").toString());return out;
    }
    private Map<String,Object> hotelView(Map<String,Object> row,Long admin,boolean detail){
        var out=new LinkedHashMap<String,Object>();long id=number(row,"id");out.put("id",Long.toString(id));
        for(String key:List.of("name","city","address"))out.put(key,row.get(key));out.put("coverUrl",image(number(row,"cover_asset_id"),admin,"PUBLIC_HOTEL",id));
        if(detail){for(String key:List.of("description","latitude","longitude"))out.put(key,row.get(key));out.put("scenicId",row.get("scenic_id")==null?null:row.get("scenic_id").toString());out.put("galleryUrls",gallery(row.get("gallery_asset_ids")).stream().map(asset->image(CatalogService.id(asset),admin,"PUBLIC_HOTEL",id)).toList());out.put("roomTypes",db.queryForList("SELECT * FROM room_type WHERE hotel_id=?"+(admin==null?" AND status='ENABLED'":"")+" ORDER BY id",id).stream().map(r->roomView(r,admin)).toList());}
        if(admin!=null){out.put("status",row.get("status"));out.put("version",row.get("version"));out.put("createdAt",Api.date(row.get("created_at")));out.put("updatedAt",Api.date(row.get("updated_at")));if(detail){out.put("coverAssetId",row.get("cover_asset_id").toString());out.put("galleryAssetIds",gallery(row.get("gallery_asset_ids")));}}return out;
    }
    public Map<String,Object> detail(long id,Long admin){var row=hotel(id,false);if(admin==null&&!"PUBLISHED".equals(row.get("status")))throw Problem.missing();return hotelView(row,admin,true);}
    public Map<String,Object> list(int page,int size,String keyword,String city,String scenicId,String status,Long admin){
        if(page<1||page>100000||size<1||size>50||!status.isEmpty()&&!Set.of("DRAFT","PUBLISHED","HIDDEN").contains(status))throw Problem.invalid("酒店查询条件不正确");
        String where=" WHERE 1=1";var args=new ArrayList<Object>();if(admin==null)where+=" AND status='PUBLISHED'";else if(!status.isEmpty()){where+=" AND status=?";args.add(status);}
        where+=searchFilters(keyword,city,scenicId,args);
        long total=db.queryForObject("SELECT COUNT(*) FROM hotel"+where,Long.class,args.toArray());args.add(size);args.add((page-1)*size);
        return Map.of("items",db.queryForList("SELECT * FROM hotel"+where+" ORDER BY id DESC LIMIT ? OFFSET ?",args.toArray()).stream().map(r->hotelView(r,admin,false)).toList(),"total",total,"page",page,"size",size);
    }
    private static String searchFilters(String keyword,String city,String scenicId,List<Object> args){
        if(keyword.length()>100||city.length()>32)throw Problem.invalid("酒店查询条件不正确");
        var filters=new StringBuilder();
        if(!keyword.isBlank()){filters.append(" AND hotel.name LIKE ?");args.add("%"+keyword.trim()+"%");}
        if(!city.isEmpty()){filters.append(" AND hotel.city=?");args.add(city);}
        if(!scenicId.isEmpty()){filters.append(" AND hotel.scenic_id=?");args.add(CatalogService.id(scenicId));}
        return filters.toString();
    }
    /** A display snapshot only; availability and order submission recheck inventory. */
    @SuppressWarnings("unchecked")
    public Map<String,Object> listForStay(int page,int size,String keyword,String city,String scenicId,LocalDate in,LocalDate out,int quantity){
        stay(in,out,quantity);
        var result=list(page,size,keyword,city,scenicId,"",null);
        var items=(List<Map<String,Object>>)result.get("items");
        if(items.isEmpty())return result;
        var args=new ArrayList<Object>();args.add(in);args.add(out);
        for(var hotel:items)args.add(Long.parseLong(hotel.get("id").toString()));
        String marks=String.join(",",Collections.nCopies(items.size(),"?"));
        var rows=db.queryForList("SELECT r.id AS room_id,r.hotel_id,i.stay_date,i.price_cents,i.total_count,i.held_count,i.sold_count,i.sale_status FROM room_type r LEFT JOIN room_inventory i ON i.room_type_id=r.id AND i.stay_date>=? AND i.stay_date<? WHERE r.status='ENABLED' AND r.hotel_id IN ("+marks+") ORDER BY r.hotel_id,r.id,i.stay_date",args.toArray());
        var rooms=new HashMap<Long,Map<Long,Map<LocalDate,Map<String,Object>>>>();
        for(var row:rows){long hotel=number(row,"hotel_id"),room=number(row,"room_id");var nights=rooms.computeIfAbsent(hotel,k->new TreeMap<>()).computeIfAbsent(room,k->new HashMap<>());if(row.get("stay_date")!=null)nights.put(day(row.get("stay_date")),row);}
        boolean cutoff=!clock.now().isBefore(arrivalDeadline(in));
        for(var hotel:items){
            var candidates=rooms.getOrDefault(Long.parseLong(hotel.get("id").toString()),Map.of());
            long bestId=0,bestAmount=Long.MAX_VALUE;int count=0;
            for(var entry:candidates.entrySet()){
                var evaluated=evaluateStay(stayDays(entry.getValue(),in,out),quantity);
                if(evaluated.unavailableDates().isEmpty()&&!cutoff){count++;long amount=evaluated.amount();if(amount<bestAmount||(amount==bestAmount&&entry.getKey()<bestId)){bestAmount=amount;bestId=entry.getKey();}}
            }
            var quote=new LinkedHashMap<String,Object>();quote.put("checkIn",in.toString());quote.put("checkOut",out.toString());quote.put("quantity",quantity);quote.put("nightCount",ChronoUnit.DAYS.between(in,out));
            quote.put("status",candidates.isEmpty()?"NO_ROOMS":cutoff?"CUTOFF":count>0?"AVAILABLE":"UNAVAILABLE");quote.put("roomTypeId",count>0?Long.toString(bestId):null);quote.put("amountCents",count>0?bestAmount:null);quote.put("bookableRoomTypeCount",count);hotel.put("stayQuote",quote);
        }
        return result;
    }
    public record StaySuggestion(LocalDate checkIn, LocalDate checkOut, int quantity, int nightCount, long amountCents) {}
    public record NextStay(String status, StaySuggestion suggestion) {}

    /** Rechecks the selected stay and searches later arrivals in the same inventory snapshot. */
    public NextStay nextStay(String keyword,String city,String scenicId,Long hotelId,Long roomTypeId,LocalDate in,LocalDate out,int quantity){
        stay(in,out,quantity);
        int nightCount=(int)ChronoUnit.DAYS.between(in,out), followingNights=nightCount-1;
        var now=clock.now();
        var firstArrival=now.isBefore(arrivalDeadline(in))?in:now.toLocalDate();
        var lastNight=tickets.windowEnd(now.toLocalDate());
        var args=new ArrayList<Object>(List.of(firstArrival,lastNight,quantity));
        String filters=searchFilters(keyword,city,scenicId,args);
        if(roomTypeId!=null){
            filters+=" AND hotel.id=? AND r.id=?";
            args.add(hotelId);
            args.add(roomTypeId);
        }
        if(firstArrival.plusDays(followingNights).isAfter(lastNight))return new NextStay("UNAVAILABLE",null);

        // One window per room type. Count and date span together reject gaps in the nightly inventory.
        String sql="""
            WITH stay_windows AS (
                SELECT i.stay_date AS check_in, COUNT(*) OVER stay_nights AS night_count,
                       MAX(i.stay_date) OVER stay_nights AS last_night,
                       SUM(i.price_cents) OVER stay_nights AS subtotal
                FROM hotel
                JOIN room_type r ON r.hotel_id=hotel.id AND r.status='ENABLED'
                JOIN room_inventory i ON i.room_type_id=r.id
                WHERE hotel.status='PUBLISHED' AND i.stay_date BETWEEN ? AND ?
                    AND i.sale_status='OPEN' AND i.total_count>=i.held_count+i.sold_count+?%s
                WINDOW stay_nights AS (PARTITION BY r.id ORDER BY i.stay_date
                    ROWS BETWEEN CURRENT ROW AND %d FOLLOWING)
            )
            SELECT check_in, MIN(subtotal) AS subtotal FROM stay_windows
            WHERE night_count=? AND DATEDIFF(last_night,check_in)=?
            GROUP BY check_in ORDER BY check_in LIMIT 1
            """.formatted(filters,followingNights);
        args.add(nightCount);
        args.add(followingNights);
        var rows=db.queryForList(sql,args.toArray());
        if(rows.isEmpty())return new NextStay("UNAVAILABLE",null);
        var earliest=rows.get(0);
        var date=day(earliest.get("check_in"));
        if(date.equals(in))return new NextStay("CURRENT_AVAILABLE",null);
        var suggestion=new StaySuggestion(date,date.plusDays(nightCount),quantity,nightCount,
            Math.multiplyExact(number(earliest,"subtotal"),quantity));
        return new NextStay("SUGGESTED",suggestion);
    }
    public Map<String,Object> saveHotel(String id,HotelWrite in,long admin){return tx.run(()->{
        long key=id==null?0:CatalogService.id(id);var before=id==null?null:one(db.queryForList("SELECT * FROM hotel WHERE id=? FOR UPDATE",key));
        if(before!=null)version(before,in.version());else if(in.version()!=null)throw Problem.invalid("新建不接受version");
        Long scenic=optionalId(in.scenicId());if(scenic!=null)tickets.parent(scenic,false);
        var images=new TreeSet<Long>();images.add(CatalogService.id(in.coverAssetId()));for(String asset:in.galleryAssetIds())images.add(CatalogService.id(asset));
        if(in.galleryAssetIds().stream().map(CatalogService::id).distinct().count()!=in.galleryAssetIds().size())throw Problem.invalid("相册图片不能重复");for(long asset:images)media.checkOwned(asset,admin);
        var now=clock.now().withNano(0);var values=Arrays.<Object>asList(in.name().trim(),in.city().trim(),scenic,in.address().trim(),in.latitude(),in.longitude(),in.description().trim(),CatalogService.id(in.coverAssetId()),encode(in.galleryAssetIds().stream().map(a->Long.toString(CatalogService.id(a))).toList()),now,now);
        if(id==null)key=catalog.insert("INSERT INTO hotel(name,city,scenic_id,address,latitude,longitude,description,cover_asset_id,gallery_asset_ids,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)",values);
        else db.update("UPDATE hotel SET name=?,city=?,scenic_id=?,address=?,latitude=?,longitude=?,description=?,cover_asset_id=?,gallery_asset_ids=?,updated_at=?,version=version+1 WHERE id=?",in.name().trim(),in.city().trim(),scenic,in.address().trim(),in.latitude(),in.longitude(),in.description().trim(),CatalogService.id(in.coverAssetId()),values.get(8),now,key);
        audit.write(admin,id==null?"HOTEL_CREATE":"HOTEL_UPDATE","HOTEL",Long.toString(key),before==null?null:Map.of("version",before.get("version")),Map.of("name",in.name().trim()),null);return detail(key,admin);
    });}
    public Map<String,Object> status(long id,HotelStatus in,long admin){return tx.run(()->{var row=one(db.queryForList("SELECT * FROM hotel WHERE id=? FOR UPDATE",id));version(row,in.version());db.update("UPDATE hotel SET status=?,updated_at=?,version=version+1 WHERE id=?",in.status(),clock.now().withNano(0),id);audit.write(admin,"HOTEL_STATUS","HOTEL",Long.toString(id),Map.of("status",row.get("status")),Map.of("status",in.status()),null);return detail(id,admin);});}
    public Map<String,Object> rooms(int page,int size,String hotelId,String status,long admin){
        if(page<1||page>100000||size<1||size>50||!status.isEmpty()&&!Set.of("ENABLED","DISABLED").contains(status))throw Problem.invalid("房型查询条件不正确");var args=new ArrayList<Object>();String where=" WHERE 1=1";
        if(!hotelId.isEmpty()){where+=" AND hotel_id=?";args.add(CatalogService.id(hotelId));}if(!status.isEmpty()){where+=" AND status=?";args.add(status);}long total=db.queryForObject("SELECT COUNT(*) FROM room_type"+where,Long.class,args.toArray());args.add(size);args.add((page-1)*size);return Map.of("items",db.queryForList("SELECT * FROM room_type"+where+" ORDER BY id LIMIT ? OFFSET ?",args.toArray()).stream().map(r->roomView(r,admin)).toList(),"total",total,"page",page,"size",size);
    }
    public Map<String,Object> saveRoom(String id,RoomWrite in,long admin){try{return tx.run(()->{
        long parent=CatalogService.id(in.hotelId()),key=id==null?0:CatalogService.id(id);var observed=id==null?null:room(key);var parents=new TreeSet<Long>();parents.add(parent);if(observed!=null)parents.add(number(observed,"hotel_id"));for(long p:parents)hotel(p,true);
        var before=id==null?null:one(db.queryForList("SELECT * FROM room_type WHERE id=? FOR UPDATE",key));
        if(before!=null){version(before,in.version());if(number(before,"hotel_id")!=number(observed,"hotel_id"))throw new Problem(409,"STATE_CONFLICT","房型归属已变化");if(parent!=number(before,"hotel_id")&&db.queryForObject("SELECT COUNT(*) FROM booking_order WHERE room_type_id=?",Integer.class,key)>0)throw new Problem(409,"STATE_CONFLICT","已有订单的房型不可更换酒店");}else if(in.version()!=null)throw Problem.invalid("新建不接受version");
        Long cover=optionalId(in.coverAssetId());if(cover!=null)media.checkOwned(cover,admin);var now=clock.now().withNano(0);
        if(id==null)key=catalog.insert("INSERT INTO room_type(hotel_id,name,bed_description,max_guests,facilities,cover_asset_id,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)",Arrays.asList(parent,in.name().trim(),in.bedDescription().trim(),in.maxGuests(),in.facilities().trim(),cover,in.status(),now,now));else db.update("UPDATE room_type SET hotel_id=?,name=?,bed_description=?,max_guests=?,facilities=?,cover_asset_id=?,status=?,updated_at=?,version=version+1 WHERE id=?",parent,in.name().trim(),in.bedDescription().trim(),in.maxGuests(),in.facilities().trim(),cover,in.status(),now,key);
        audit.write(admin,id==null?"ROOM_CREATE":"ROOM_UPDATE","ROOM",Long.toString(key),before==null?null:Map.of("version",before.get("version")),Map.of("hotelId",Long.toString(parent),"status",in.status()),null);return roomView(room(key),admin);
    });}catch(DuplicateKeyException duplicate){throw new Problem(409,"STATE_CONFLICT","该酒店已有同名房型");}}
    public void stay(LocalDate in,LocalDate out,int quantity){if(in==null||out==null||quantity<1||quantity>5||ChronoUnit.DAYS.between(in,out)<1||ChronoUnit.DAYS.between(in,out)>14)throw Problem.invalid("请选择1至14晚及1至5间房");tickets.window(in);tickets.window(out.minusDays(1));}
    static LocalDateTime arrivalDeadline(LocalDate checkIn) { return checkIn.plusDays(1).atStartOfDay(); }
    public List<Map<String,Object>> calendar(long id,LocalDate start,LocalDate end,boolean admin){
        if(start==null||end==null||end.isBefore(start)||ChronoUnit.DAYS.between(start,end)>89)throw Problem.invalid("请提供最多90天的有效日历范围");if(!admin){tickets.window(start);tickets.window(end);}else if(!end.isBefore(clock.now().toLocalDate()))tickets.window(end);
        var room=room(id);var parent=hotel(number(room,"hotel_id"),false);if(!admin&&(!"ENABLED".equals(room.get("status"))||!"PUBLISHED".equals(parent.get("status"))))throw Problem.missing();
        var rows=new HashMap<LocalDate,Map<String,Object>>();for(var r:db.queryForList("SELECT * FROM room_inventory WHERE room_type_id=? AND stay_date BETWEEN ? AND ? ORDER BY stay_date",id,start,end))rows.put(day(r.get("stay_date")),r);
        var days=stayDays(rows,start,end.plusDays(1));
        if(admin)for(var item:days){var r=rows.get(LocalDate.parse(item.get("date").toString()));item.put("totalCount",r==null?0:r.get("total_count"));item.put("heldCount",r==null?0:r.get("held_count"));item.put("soldCount",r==null?0:r.get("sold_count"));item.put("version",r==null?null:r.get("version"));}
        return days;
    }
    private List<Map<String,Object>> stayDays(Map<LocalDate,Map<String,Object>> rows,LocalDate in,LocalDate out){
        var days=new ArrayList<Map<String,Object>>();for(var d=in;d.isBefore(out);d=d.plusDays(1)){var r=rows.get(d);var item=new LinkedHashMap<String,Object>();item.put("date",d.toString());item.put("priceCents",r==null?null:r.get("price_cents"));item.put("availableCount",r==null?0:number(r,"total_count")-number(r,"held_count")-number(r,"sold_count"));item.put("saleStatus",r==null?"UNCONFIGURED":r.get("sale_status"));days.add(item);}return days;
    }
    private record StayEvaluation(List<String> unavailableDates,long amount) {}
    private StayEvaluation evaluateStay(List<Map<String,Object>> days,int quantity){var missing=new ArrayList<String>();long amount=0;for(var d:days){if(!"OPEN".equals(d.get("saleStatus"))||((Number)d.get("availableCount")).longValue()<quantity||d.get("priceCents")==null)missing.add(d.get("date").toString());if(d.get("priceCents")!=null)amount=Math.addExact(amount,Math.multiplyExact(((Number)d.get("priceCents")).longValue(),quantity));}return new StayEvaluation(missing,amount);}
    public Map<String,Object> availability(long id,LocalDate in,LocalDate out,int quantity){stay(in,out,quantity);var days=calendar(id,in,out.minusDays(1),false);var evaluation=evaluateStay(days,quantity);var result=new LinkedHashMap<String,Object>();result.put("roomTypeId",Long.toString(id));result.put("checkIn",in.toString());result.put("checkOut",out.toString());result.put("quantity",quantity);result.put("nightCount",days.size());result.put("bookable",evaluation.unavailableDates().isEmpty()&&clock.now().isBefore(arrivalDeadline(in)));result.put("amountCents",evaluation.unavailableDates().isEmpty()?evaluation.amount():null);result.put("unavailableDates",evaluation.unavailableDates());result.put("days",days);return result;}
    public List<Map<String,Object>> writeCalendar(long id,CalendarWrite in,long admin){
        if(in.days().stream().map(DayWrite::date).distinct().count()!=in.days().size())throw Problem.invalid("日期不能重复");var days=in.days().stream().sorted(Comparator.comparing(DayWrite::date)).toList();
        try{return tx.run(()->{var observed=room(id);hotel(number(observed,"hotel_id"),true);lockRoom(id,number(observed,"hotel_id"));var current=new HashMap<LocalDate,Map<String,Object>>();var conflicts=new ArrayList<String>();int currentVersion=0;
            for(var d:days){tickets.window(d.date());var rows=db.queryForList("SELECT * FROM room_inventory WHERE room_type_id=? AND stay_date=? FOR UPDATE",id,d.date());var r=rows.isEmpty()?null:rows.get(0);current.put(d.date(),r);if(r==null?d.version()!=null:d.version()==null||number(r,"version")!=d.version()){conflicts.add(d.date().toString());if(r!=null)currentVersion=(int)number(r,"version");}}
            if(!conflicts.isEmpty())throw new Problem(409,"VERSION_CONFLICT","房量日历已变化，请重新加载",Map.of("currentVersion",currentVersion,"conflictDates",conflicts));var now=clock.now().withNano(0);
            for(var d:days){var r=current.get(d.date());if(r!=null&&d.totalCount()<number(r,"held_count")+number(r,"sold_count"))throw new Problem(409,"STATE_CONFLICT","房间总量不能低于占用与已售");if(r==null)db.update("INSERT INTO room_inventory(room_type_id,stay_date,price_cents,total_count,sale_status,created_at,updated_at) VALUES (?,?,?,?,?,?,?)",id,d.date(),d.priceCents(),d.totalCount(),d.saleStatus(),now,now);else db.update("UPDATE room_inventory SET price_cents=?,total_count=?,sale_status=?,updated_at=?,version=version+1 WHERE id=?",d.priceCents(),d.totalCount(),d.saleStatus(),now,r.get("id"));}
            audit.write(admin,"ROOM_CALENDAR","ROOM",Long.toString(id),null,Map.of("dates",days.stream().map(d->d.date().toString()).toList()),null);return calendar(id,days.get(0).date(),days.get(days.size()-1).date(),true);
        });}catch(DuplicateKeyException race){throw new Problem(409,"VERSION_CONFLICT","房量日历已被其他操作创建",Map.of("currentVersion",1,"conflictDates",days.stream().map(d->d.date().toString()).toList()));}
    }
}
