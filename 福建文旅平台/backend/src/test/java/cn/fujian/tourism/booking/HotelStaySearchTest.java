package cn.fujian.tourism.booking;

import cn.fujian.tourism.catalog.CatalogService;
import cn.fujian.tourism.common.*;
import cn.fujian.tourism.media.MediaService;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.time.*;
import java.util.*;
import org.junit.jupiter.api.*;
import org.springframework.jdbc.core.JdbcTemplate;
import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;

class HotelStaySearchTest {
    JdbcTemplate db; BusinessClock clock; HotelService hotels; LocalDate today=LocalDate.of(2026,1,1),in=today.plusDays(1);
    List<Map<String,Object>> inventory;
    @BeforeEach void setup(){
        db=mock(JdbcTemplate.class);clock=mock(BusinessClock.class);when(clock.now()).thenReturn(today.atTime(10,0));
        var tickets=new TicketService(db,null,null,null,clock,90);
        hotels=new HotelService(db,mock(CatalogService.class),null,null,mock(MediaService.class),new ObjectMapper(),clock,tickets);
        inventory=new ArrayList<>();
        when(db.queryForObject(anyString(),eq(Long.class),any(Object[].class))).thenReturn(2L);
        when(db.queryForList(anyString(),any(Object[].class))).thenAnswer(call->{String sql=call.getArgument(0);if(sql.contains("FROM hotel"))return List.of(hotel(1),hotel(2));if(sql.contains("FROM room_type r"))return inventory;throw new AssertionError(sql);});
    }
    Map<String,Object> hotel(long id){return new HashMap<>(Map.of("id",id,"name","hotel","city","city","address","address","cover_asset_id",1L));}
    Map<String,Object> row(long hotel,long room,LocalDate date,Long price,long total,String status){var m=new HashMap<String,Object>();m.put("hotel_id",hotel);m.put("room_id",room);m.put("stay_date",date);m.put("price_cents",price);m.put("total_count",total);m.put("held_count",0);m.put("sold_count",0);m.put("sale_status",status);return m;}
    @SuppressWarnings("unchecked") Map<String,Object> quote(int hotelIndex,LocalDate start,LocalDate end,int quantity){var result=hotels.listForStay(1,10,"","","",start,end,quantity);return (Map<String,Object>)((List<Map<String,Object>>)result.get("items")).get(hotelIndex).get("stayQuote");}
    @Test void fullRoomRequiredAndOneBatchQuery(){
        inventory.add(row(1,10,in,100L,4,"OPEN"));inventory.add(row(1,11,in.plusDays(1),100L,4,"OPEN"));
        var q=quote(0,in,in.plusDays(2),2);assertEquals("UNAVAILABLE",q.get("status"));assertNull(q.get("amountCents"));assertEquals("NO_ROOMS",quote(1,in,in.plusDays(2),2).get("status"));
        verify(db,times(2)).queryForList(startsWith("SELECT r.id AS room_id"),any(Object[].class));
    }
    @Test void cheapestCompleteTotalIncludesQuantityAndTieUsesId(){
        for(long id:List.of(20L,10L)){inventory.add(row(1,id,in,100L,5,"OPEN"));inventory.add(row(1,id,in.plusDays(1),400L,5,"OPEN"));}
        inventory.add(row(1,30,in,1L,5,"OPEN"));inventory.add(row(1,30,in.plusDays(1),900L,5,"OPEN"));
        var q=quote(0,in,in.plusDays(2),2);assertEquals("AVAILABLE",q.get("status"));assertEquals("10",q.get("roomTypeId"));assertEquals(1000L,q.get("amountCents"));assertEquals(3,q.get("bookableRoomTypeCount"));
    }
    @Test void missingClosedShortAndNoPriceCannotQuote(){
        inventory.add(row(1,10,in,100L,5,"OPEN"));inventory.add(row(1,11,in,100L,5,"CLOSED"));inventory.add(row(1,11,in.plusDays(1),100L,5,"OPEN"));inventory.add(row(1,12,in,100L,1,"OPEN"));inventory.add(row(1,12,in.plusDays(1),100L,5,"OPEN"));inventory.add(row(1,13,in,null,5,"OPEN"));inventory.add(row(1,13,in.plusDays(1),100L,5,"OPEN"));
        assertEquals("UNAVAILABLE",quote(0,in,in.plusDays(2),2).get("status"));
    }
    @Test void sameDayQuotesRemainAvailableThroughLateEveningAndValidateStayBounds(){
        inventory.add(row(1,10,today,500L,5,"OPEN"));
        for(var time:List.of(today.atTime(14,0),today.atTime(23,59,59))){
            when(clock.now()).thenReturn(time);
            var q=quote(0,today,today.plusDays(1),1);
            assertEquals("AVAILABLE",q.get("status"));
            assertEquals(500L,q.get("amountCents"));
        }
        assertThrows(Problem.class,()->quote(0,in,in,1));assertThrows(Problem.class,()->quote(0,in,in.plusDays(15),1));assertThrows(Problem.class,()->quote(0,in,in.plusDays(1),6));assertThrows(Problem.class,()->quote(0,today.plusDays(89),today.plusDays(91),1));assertDoesNotThrow(()->quote(0,today.plusDays(89),today.plusDays(90),5));
        when(clock.now()).thenReturn(today.plusDays(1).atStartOfDay());
        assertThrows(Problem.class,()->quote(0,today,today.plusDays(1),1));
    }
    @Test void legacyListAndSqlVisibility(){
        var result=hotels.list(1,10,"","","","",null);assertFalse(((Map<?,?>)((List<?>)result.get("items")).get(0)).containsKey("stayQuote"));
        quote(0,in,in.plusDays(1),1);verify(db,atLeastOnce()).queryForList(contains("status='PUBLISHED'"),any(Object[].class));verify(db).queryForList(contains("r.status='ENABLED'"),any(Object[].class));
    }
}
