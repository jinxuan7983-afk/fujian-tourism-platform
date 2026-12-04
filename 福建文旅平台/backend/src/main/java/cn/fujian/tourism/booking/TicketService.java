package cn.fujian.tourism.booking;

import cn.fujian.tourism.catalog.CatalogService;
import cn.fujian.tourism.common.*;
import jakarta.validation.Valid;
import jakarta.validation.constraints.*;
import java.time.*;
import java.util.*;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.beans.factory.annotation.Value;

@Service
public class TicketService {
    private final JdbcTemplate db;private final CatalogService catalog;private final BookingTransactions tx;private final Audit audit;private final BusinessClock clock;
    private final int windowDays;
    public TicketService(JdbcTemplate db,CatalogService catalog,BookingTransactions tx,Audit audit,BusinessClock clock,@Value("${app.booking-window-days:90}") int windowDays){this.db=db;this.catalog=catalog;this.tx=tx;this.audit=audit;this.clock=clock;this.windowDays=windowDays;if(windowDays<1||windowDays>90)throw new IllegalArgumentException("预订窗口配置须为1至90天");}
    public record TicketWrite(@NotBlank String scenicId,@NotBlank @Size(max=64) String name,@NotBlank @Size(max=5000) String bookingNotice,@NotBlank @Pattern(regexp="ENABLED|DISABLED") String status,@Min(1) Integer version){}
    public record DayWrite(@NotNull LocalDate date,@NotNull @Min(0) @Max(100000000) Long priceCents,@NotNull @Min(0) @Max(1000000) Integer totalCount,@NotBlank @Pattern(regexp="OPEN|CLOSED") String saleStatus,@Min(1) Integer version){}
    public record CalendarWrite(@NotNull @Size(min=1,max=31) List<@Valid DayWrite> days){}
    public static long number(Map<String,Object> row,String field){return ((Number)row.get(field)).longValue();}
    public static LocalDate day(Object value){return value instanceof LocalDate d?d:((java.sql.Date)value).toLocalDate();}
    public static Map<String,Object> one(List<Map<String,Object>> rows){if(rows.isEmpty())throw Problem.missing();return rows.get(0);}
    LocalDate windowEnd(LocalDate today){return today.plusDays(windowDays-1);}
    public void window(LocalDate date){LocalDate today=clock.now().toLocalDate();if(date.isBefore(today)||date.isAfter(windowEnd(today)))throw Problem.invalid("日期超出当前预订窗口");}
    private void range(LocalDate start,LocalDate end,boolean admin){if(start==null||end==null||end.isBefore(start)||end.toEpochDay()-start.toEpochDay()>89)throw Problem.invalid("请提供最多90天的有效日历范围");if(!admin){window(start);window(end);}else if(end.isAfter(clock.now().toLocalDate().plusDays(windowDays-1)))throw Problem.invalid("日期超出当前预订窗口");}
    public Map<String,Object> product(long id){return one(db.queryForList("SELECT * FROM ticket_product WHERE id=?",id));}
    public Map<String,Object> parent(long scenic,boolean lock){return one(db.queryForList("SELECT * FROM scenic_spot WHERE id=?"+(lock?" FOR SHARE":""),scenic));}
    public Map<String,Object> lockProduct(long id,long scenic){var product=one(db.queryForList("SELECT * FROM ticket_product WHERE id=? FOR SHARE",id));if(number(product,"scenic_id")!=scenic)throw new Problem(409,"STATE_CONFLICT","票种归属已更新，请重新选择");return product;}
    private Map<String,Object> view(Map<String,Object> row){return Map.of("id",row.get("id").toString(),"scenicId",row.get("scenic_id").toString(),"name",row.get("name"),"bookingNotice",row.get("booking_notice"),"status",row.get("status"),"version",row.get("version"),"bookingWindowDays",windowDays);}
    public Object list(Long scenic,boolean admin,int page,int size,String status){
        if(page<1||page>100000||size<1||size>50||!status.isEmpty()&&!Set.of("ENABLED","DISABLED").contains(status))throw Problem.invalid("查询条件不正确");
        var args=new ArrayList<Object>();String where=" WHERE 1=1";
        if(scenic!=null){if(!admin&&!"PUBLISHED".equals(parent(scenic,false).get("status")))throw Problem.missing();where+=" AND scenic_id=?";args.add(scenic);}
        if(!admin){where+=" AND status='ENABLED'";}else if(!status.isEmpty()){where+=" AND status=?";args.add(status);}
        long total=db.queryForObject("SELECT COUNT(*) FROM ticket_product"+where,Long.class,args.toArray());String sql="SELECT * FROM ticket_product"+where+" ORDER BY id";
        if(admin){sql+=" LIMIT ? OFFSET ?";args.add(size);args.add((page-1)*size);}
        var items=db.queryForList(sql,args.toArray()).stream().map(this::view).toList();return admin?Map.of("items",items,"total",total,"page",page,"size",size):items;
    }
    public Map<String,Object> save(String id,TicketWrite in,long admin){return tx.run(()->{
        long scenic=CatalogService.id(in.scenicId()),key=id==null?0:CatalogService.id(id);var observed=id==null?null:product(key);
        var parents=new TreeSet<Long>();parents.add(scenic);if(observed!=null)parents.add(number(observed,"scenic_id"));for(long parent:parents)parent(parent,true);
        Map<String,Object> before=id==null?null:one(db.queryForList("SELECT * FROM ticket_product WHERE id=? FOR UPDATE",key));
        if(before!=null){if(in.version()==null)throw Problem.invalid("编辑须提供version");if(number(before,"version")!=in.version())throw new Problem(409,"VERSION_CONFLICT","票种已更新",Map.of("currentVersion",before.get("version")));if(number(before,"scenic_id")!=number(observed,"scenic_id"))throw new Problem(409,"STATE_CONFLICT","票种归属已更新");if(scenic!=number(before,"scenic_id")&&db.queryForObject("SELECT COUNT(*) FROM booking_order WHERE ticket_product_id=?",Integer.class,key)>0)throw new Problem(409,"STATE_CONFLICT","已有订单的票种不可更换景点");}
        else if(in.version()!=null)throw Problem.invalid("新建不接受version");
        var now=clock.now().withNano(0);
        if(id==null)key=catalog.insert("INSERT INTO ticket_product(scenic_id,name,booking_notice,status,created_at,updated_at) VALUES (?,?,?,?,?,?)",List.of(scenic,in.name().trim(),in.bookingNotice().trim(),in.status(),now,now));
        else db.update("UPDATE ticket_product SET scenic_id=?,name=?,booking_notice=?,status=?,updated_at=?,version=version+1 WHERE id=?",scenic,in.name().trim(),in.bookingNotice().trim(),in.status(),now,key);
        audit.write(admin,id==null?"TICKET_CREATE":"TICKET_UPDATE","TICKET",Long.toString(key),before==null?null:Map.of("version",before.get("version")),Map.of("scenicId",in.scenicId(),"status",in.status()),null);return view(product(key));
    });}
    public List<Map<String,Object>> calendar(long id,LocalDate start,LocalDate end,boolean admin){
        range(start,end,admin);var product=product(id);var scenic=parent(number(product,"scenic_id"),false);
        if(!admin&&(!"ENABLED".equals(product.get("status"))||!"PUBLISHED".equals(scenic.get("status"))))throw Problem.missing();
        var byDate=new HashMap<LocalDate,Map<String,Object>>();for(var row:db.queryForList("SELECT * FROM ticket_inventory WHERE ticket_product_id=? AND use_date BETWEEN ? AND ? ORDER BY use_date",id,start,end))byDate.put(day(row.get("use_date")),row);
        var result=new ArrayList<Map<String,Object>>();for(LocalDate d=start;!d.isAfter(end);d=d.plusDays(1)){
            var row=byDate.get(d);var item=new LinkedHashMap<String,Object>();item.put("date",d.toString());item.put("priceCents",row==null?null:row.get("price_cents"));item.put("availableCount",row==null?0:number(row,"total_count")-number(row,"held_count")-number(row,"sold_count"));item.put("saleStatus",row==null?"UNCONFIGURED":row.get("sale_status"));
            if(admin){for(String field:List.of("total_count","held_count","sold_count"))item.put(switch(field){case "total_count"->"totalCount";case "held_count"->"heldCount";default->"soldCount";},row==null?0:row.get(field));item.put("version",row==null?null:row.get("version"));}
            else item.put("bookable",row!=null&&"OPEN".equals(row.get("sale_status"))&&((Number)item.get("availableCount")).longValue()>0&&clock.now().isBefore(d.atStartOfDay()));result.add(item);
        }return result;
    }
    public List<Map<String,Object>> writeCalendar(long id,CalendarWrite in,long admin){
        if(in.days().stream().map(DayWrite::date).distinct().count()!=in.days().size())throw Problem.invalid("日期不能重复");
        var days=in.days().stream().sorted(Comparator.comparing(DayWrite::date)).toList();
        try{return tx.run(()->{
            var observed=product(id);parent(number(observed,"scenic_id"),true);lockProduct(id,number(observed,"scenic_id"));
            var current=new HashMap<LocalDate,Map<String,Object>>();var conflicts=new ArrayList<String>();int version=0;
            for(var d:days){window(d.date());var rows=db.queryForList("SELECT * FROM ticket_inventory WHERE ticket_product_id=? AND use_date=? FOR UPDATE",id,d.date());var row=rows.isEmpty()?null:rows.get(0);current.put(d.date(),row);if(row==null?d.version()!=null:d.version()==null||number(row,"version")!=d.version()){conflicts.add(d.date().toString());if(row!=null)version=(int)number(row,"version");}}
            if(!conflicts.isEmpty())throw new Problem(409,"VERSION_CONFLICT","日历已变化，请重新加载",Map.of("conflictDates",conflicts,"currentVersion",version));
            var now=clock.now().withNano(0);for(var d:days){var row=current.get(d.date());if(row!=null&&d.totalCount()<number(row,"held_count")+number(row,"sold_count"))throw new Problem(409,"STATE_CONFLICT","总量不能低于占用与已售数量");if(row==null)db.update("INSERT INTO ticket_inventory(ticket_product_id,use_date,price_cents,total_count,sale_status,created_at,updated_at) VALUES (?,?,?,?,?,?,?)",id,d.date(),d.priceCents(),d.totalCount(),d.saleStatus(),now,now);else db.update("UPDATE ticket_inventory SET price_cents=?,total_count=?,sale_status=?,updated_at=?,version=version+1 WHERE id=?",d.priceCents(),d.totalCount(),d.saleStatus(),now,row.get("id"));}
            audit.write(admin,"TICKET_CALENDAR","TICKET",Long.toString(id),null,Map.of("dates",days.stream().map(d->d.date().toString()).toList()),null);return calendar(id,days.get(0).date(),days.get(days.size()-1).date(),true);
        });}catch(DuplicateKeyException race){throw new Problem(409,"VERSION_CONFLICT","日历已被其他操作创建，请重新加载",Map.of("currentVersion",1,"conflictDates",days.stream().map(d->d.date().toString()).toList()));}
    }
}
