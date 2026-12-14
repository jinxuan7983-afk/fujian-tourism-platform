package cn.fujian.tourism.booking;

import cn.fujian.tourism.auth.AuthService;
import cn.fujian.tourism.catalog.CatalogService;
import cn.fujian.tourism.common.Api;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.validation.Valid;
import java.time.LocalDate;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;

@RestController
@RequestMapping("/api/v1")
public class BookingController {
    private final TicketService tickets;private final OrderService orders;private final AuthService auth;
    public BookingController(TicketService tickets,OrderService orders,AuthService auth){this.tickets=tickets;this.orders=orders;this.auth=auth;}
    @GetMapping("/spots/{id}/tickets") Api products(@PathVariable String id,HttpServletRequest r){auth.validateOptional(r);return Api.ok(tickets.list(CatalogService.id(id),false,1,50,""));}
    @GetMapping("/tickets/{id}/calendar") Api calendar(@PathVariable String id,@RequestParam LocalDate startDate,@RequestParam LocalDate endDate,HttpServletRequest r){auth.validateOptional(r);return Api.ok(tickets.calendar(CatalogService.id(id),startDate,endDate,false));}
    @GetMapping("/admin/tickets") Api products(HttpServletRequest r,@RequestParam(defaultValue="1") int page,@RequestParam(defaultValue="10") int size,@RequestParam(defaultValue="") String scenicId,@RequestParam(defaultValue="") String status){auth.admin(r);return Api.ok(tickets.list(scenicId.isEmpty()?null:CatalogService.id(scenicId),true,page,size,status));}
    @PostMapping("/admin/tickets") ResponseEntity<Api> create(@RequestBody @Valid TicketService.TicketWrite in,HttpServletRequest r){return ResponseEntity.status(201).body(Api.ok(tickets.save(null,in,AuthService.id(auth.admin(r)))));}
    @PutMapping("/admin/tickets/{id}") Api update(@PathVariable String id,@RequestBody @Valid TicketService.TicketWrite in,HttpServletRequest r){return Api.ok(tickets.save(id,in,AuthService.id(auth.admin(r))));}
    @GetMapping("/admin/tickets/{id}/calendar") Api adminCalendar(@PathVariable String id,@RequestParam LocalDate startDate,@RequestParam LocalDate endDate,HttpServletRequest r){auth.admin(r);return Api.ok(tickets.calendar(CatalogService.id(id),startDate,endDate,true));}
    @PutMapping("/admin/tickets/{id}/calendar") Api saveCalendar(@PathVariable String id,@RequestBody @Valid TicketService.CalendarWrite in,HttpServletRequest r){return Api.ok(tickets.writeCalendar(CatalogService.id(id),in,AuthService.id(auth.admin(r))));}
    @PostMapping("/orders") ResponseEntity<Api> order(@RequestBody @Valid OrderService.OrderCreate in,HttpServletRequest r){var user=auth.user(r);var result=orders.create(in,user);return ResponseEntity.status(result.created()?201:200).body(Api.ok(orders.detail(result.orderNo(),AuthService.id(user))));}
    @GetMapping("/me/orders")
    Api mine(HttpServletRequest r,@RequestParam(defaultValue="1") int page,@RequestParam(defaultValue="10") int size,
            @RequestParam(defaultValue="") String type,@RequestParam(defaultValue="") String status,
            @RequestParam(defaultValue="") String clientRequestId,@RequestParam(defaultValue="") String refundStatus,
            @RequestParam(defaultValue="") String keyword,@RequestParam(defaultValue="false") boolean includeCounts){
        long owner=AuthService.id(auth.user(r));
        return Api.ok(orders.list(owner,page,size,type,status,"","",null,null,clientRequestId,refundStatus,null,"START",
                new OrderService.ListOptions(keyword.strip(),includeCounts,false)));
    }
    @GetMapping("/me/orders/{number}") Api mine(@PathVariable String number,HttpServletRequest r){return Api.ok(orders.detail(number,AuthService.id(auth.user(r))));}
    @PostMapping("/me/orders/{number}/demo-pay") Api pay(@PathVariable String number,HttpServletRequest r){return Api.ok(orders.act(number,AuthService.id(auth.user(r)),null,"DEMO_PAY",null));}
    @PostMapping("/me/orders/{number}/check-in") Api checkIn(@PathVariable String number,HttpServletRequest r){return Api.ok(orders.act(number,AuthService.id(auth.user(r)),null,"CHECK_IN",null));}
    @PostMapping("/me/orders/{number}/cancel") Api cancel(@PathVariable String number,@RequestBody @Valid OrderService.CancelWrite in,HttpServletRequest r){return Api.ok(orders.act(number,AuthService.id(auth.user(r)),null,"CANCEL",in.reason()));}
    @PostMapping("/me/orders/{number}/request-refund") Api requestRefund(@PathVariable String number,@RequestBody @Valid OrderService.RefundRequestWrite in,HttpServletRequest r){return Api.ok(orders.requestRefund(number,AuthService.id(auth.user(r)),in.reason(),in.attempt()));}
    @GetMapping("/admin/orders")
    Api all(HttpServletRequest r,@RequestParam(defaultValue="1") int page,@RequestParam(defaultValue="10") int size,
            @RequestParam(defaultValue="") String type,@RequestParam(defaultValue="") String status,
            @RequestParam(defaultValue="") String orderNo,@RequestParam(defaultValue="") String userId,
            @RequestParam(required=false) LocalDate startDate,@RequestParam(required=false) LocalDate endDate,
            @RequestParam(defaultValue="") String refundStatus,@RequestParam(required=false) LocalDate serviceDate,
            @RequestParam(defaultValue="START") String dateKind,@RequestParam(defaultValue="false") boolean overdue){
        auth.admin(r);
        return Api.ok(orders.list(null,page,size,type,status,orderNo,userId,startDate,endDate,"",refundStatus,serviceDate,dateKind,
                new OrderService.ListOptions("",false,overdue)));
    }
    @GetMapping("/admin/orders/{number}") Api all(@PathVariable String number,HttpServletRequest r,@RequestParam(defaultValue="false") boolean revealPhone){
        return Api.ok(orders.adminDetail(number,AuthService.id(auth.admin(r)),revealPhone));
    }
    @PostMapping("/admin/orders/{number}/cancel") Api cancelAdmin(@PathVariable String number,@RequestBody @Valid OrderService.CancelWrite in,HttpServletRequest r){return Api.ok(orders.act(number,null,AuthService.id(auth.admin(r)),"CANCEL",in.reason()));}
    @PostMapping("/admin/orders/{number}/complete") Api complete(@PathVariable String number,@RequestBody @Valid OrderService.AdminActionWrite in,HttpServletRequest r){return Api.ok(orders.act(number,null,AuthService.id(auth.admin(r)),"COMPLETE",in.reason()));}
    @PostMapping("/admin/orders/{number}/check-in") Api checkIn(@PathVariable String number,@RequestBody @Valid OrderService.AdminActionWrite in,HttpServletRequest r){return Api.ok(orders.act(number,null,AuthService.id(auth.admin(r)),"CHECK_IN",in.reason()));}
    @PostMapping("/admin/orders/{number}/no-show") Api noShow(@PathVariable String number,@RequestBody @Valid OrderService.AdminActionWrite in,HttpServletRequest r){return Api.ok(orders.act(number,null,AuthService.id(auth.admin(r)),"NO_SHOW",in.reason()));}
    @PostMapping("/admin/orders/{number}/refund") Api refund(@PathVariable String number,@RequestBody @Valid OrderService.RefundReviewWrite in,HttpServletRequest r){return Api.ok(orders.reviewRefund(number,AuthService.id(auth.admin(r)),in.reason(),in.attempt(),true));}
    @PostMapping("/admin/orders/{number}/reject-refund") Api rejectRefund(@PathVariable String number,@RequestBody @Valid OrderService.RefundReviewWrite in,HttpServletRequest r){return Api.ok(orders.reviewRefund(number,AuthService.id(auth.admin(r)),in.reason(),in.attempt(),false));}
}
