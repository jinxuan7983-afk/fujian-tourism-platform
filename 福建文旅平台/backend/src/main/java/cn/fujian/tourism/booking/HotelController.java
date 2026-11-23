package cn.fujian.tourism.booking;

import cn.fujian.tourism.auth.AuthService;
import cn.fujian.tourism.catalog.CatalogService;
import cn.fujian.tourism.common.Api;
import cn.fujian.tourism.common.Problem;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.validation.Valid;
import java.time.LocalDate;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;

@RestController
@RequestMapping("/api/v1")
public class HotelController {
    private final HotelService hotels;private final AuthService auth;
    public HotelController(HotelService hotels,AuthService auth){this.hotels=hotels;this.auth=auth;}
    @GetMapping("/hotels") Api list(HttpServletRequest r,@RequestParam(defaultValue="1") int page,@RequestParam(defaultValue="10") int size,@RequestParam(defaultValue="") String keyword,@RequestParam(defaultValue="") String city,@RequestParam(defaultValue="") String scenicId,@RequestParam(required=false) LocalDate checkIn,@RequestParam(required=false) LocalDate checkOut,@RequestParam(required=false) Integer quantity){
        auth.validateOptional(r);
        boolean supplied=r.getParameter("checkIn")!=null||r.getParameter("checkOut")!=null||r.getParameter("quantity")!=null;
        if(!supplied&&checkIn==null&&checkOut==null&&quantity==null)return Api.ok(hotels.list(page,size,keyword,city,scenicId,"",null));
        if(checkIn==null||checkOut==null||quantity==null)throw Problem.invalid("入住日期、离店日期和房间数须同时提供");
        return Api.ok(hotels.listForStay(page,size,keyword,city,scenicId,checkIn,checkOut,quantity));
    }
    @GetMapping("/hotels/next-stay")
    Api nextStay(HttpServletRequest r,@RequestParam(defaultValue="") String keyword,@RequestParam(defaultValue="") String city,
        @RequestParam(defaultValue="") String scenicId,@RequestParam(required=false) String hotelId,
        @RequestParam(required=false) String roomTypeId,@RequestParam LocalDate checkIn,@RequestParam LocalDate checkOut,@RequestParam int quantity){
        auth.validateOptional(r);
        if((hotelId==null)!=(roomTypeId==null))throw Problem.invalid("酒店和房型须同时提供");
        Long hotel=hotelId==null?null:CatalogService.id(hotelId);
        Long room=roomTypeId==null?null:CatalogService.id(roomTypeId);
        var result=hotels.nextStay(keyword,city,scenicId,hotel,room,checkIn,checkOut,quantity);
        if(room==null)return Api.ok(result);
        return Api.ok(new RoomNextStay(Long.toString(hotel),Long.toString(room),result.status(),result.suggestion()));
    }
    private record RoomNextStay(String hotelId,String roomTypeId,String status,HotelService.StaySuggestion suggestion) {}
    @GetMapping("/hotels/{id}") Api detail(@PathVariable String id,HttpServletRequest r){auth.validateOptional(r);return Api.ok(hotels.detail(CatalogService.id(id),null));}
    @GetMapping("/room-types/{id}/availability") Api availability(@PathVariable String id,@RequestParam LocalDate checkIn,@RequestParam LocalDate checkOut,@RequestParam(defaultValue="1") int quantity,HttpServletRequest r){auth.validateOptional(r);return Api.ok(hotels.availability(CatalogService.id(id),checkIn,checkOut,quantity));}
    @GetMapping("/admin/hotels") Api adminList(HttpServletRequest r,@RequestParam(defaultValue="1") int page,@RequestParam(defaultValue="10") int size,@RequestParam(defaultValue="") String keyword,@RequestParam(defaultValue="") String city,@RequestParam(defaultValue="") String status){return Api.ok(hotels.list(page,size,keyword,city,"",status,AuthService.id(auth.admin(r))));}
    @GetMapping("/admin/hotels/{id}") Api adminDetail(@PathVariable String id,HttpServletRequest r){return Api.ok(hotels.detail(CatalogService.id(id),AuthService.id(auth.admin(r))));}
    @PostMapping("/admin/hotels") ResponseEntity<Api> create(@RequestBody @Valid HotelService.HotelWrite in,HttpServletRequest r){return ResponseEntity.status(201).body(Api.ok(hotels.saveHotel(null,in,AuthService.id(auth.admin(r)))));}
    @PutMapping("/admin/hotels/{id}") Api update(@PathVariable String id,@RequestBody @Valid HotelService.HotelWrite in,HttpServletRequest r){return Api.ok(hotels.saveHotel(id,in,AuthService.id(auth.admin(r))));}
    @PatchMapping("/admin/hotels/{id}/status") Api status(@PathVariable String id,@RequestBody @Valid HotelService.HotelStatus in,HttpServletRequest r){return Api.ok(hotels.status(CatalogService.id(id),in,AuthService.id(auth.admin(r))));}
    @GetMapping("/admin/room-types") Api rooms(HttpServletRequest r,@RequestParam(defaultValue="1") int page,@RequestParam(defaultValue="10") int size,@RequestParam(defaultValue="") String hotelId,@RequestParam(defaultValue="") String status){return Api.ok(hotels.rooms(page,size,hotelId,status,AuthService.id(auth.admin(r))));}
    @PostMapping("/admin/room-types") ResponseEntity<Api> createRoom(@RequestBody @Valid HotelService.RoomWrite in,HttpServletRequest r){return ResponseEntity.status(201).body(Api.ok(hotels.saveRoom(null,in,AuthService.id(auth.admin(r)))));}
    @PutMapping("/admin/room-types/{id}") Api updateRoom(@PathVariable String id,@RequestBody @Valid HotelService.RoomWrite in,HttpServletRequest r){return Api.ok(hotels.saveRoom(id,in,AuthService.id(auth.admin(r))));}
    @GetMapping("/admin/room-types/{id}/calendar") Api calendar(@PathVariable String id,@RequestParam LocalDate startDate,@RequestParam LocalDate endDate,HttpServletRequest r){auth.admin(r);return Api.ok(hotels.calendar(CatalogService.id(id),startDate,endDate,true));}
    @PutMapping("/admin/room-types/{id}/calendar") Api calendar(@PathVariable String id,@RequestBody @Valid TicketService.CalendarWrite in,HttpServletRequest r){return Api.ok(hotels.writeCalendar(CatalogService.id(id),in,AuthService.id(auth.admin(r))));}
}
