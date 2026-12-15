package cn.fujian.tourism.stats;

import cn.fujian.tourism.auth.AuthService;
import cn.fujian.tourism.common.Api;
import jakarta.servlet.http.HttpServletRequest;
import org.springframework.web.bind.annotation.*;

@RestController
@RequestMapping("/api/v1/admin")
public class StatsController {
    private final StatsService stats;private final AuthService auth;
    public StatsController(StatsService stats,AuthService auth){this.stats=stats;this.auth=auth;}
    @GetMapping("/stats/overview") Api overview(HttpServletRequest r,@RequestParam String startDate,@RequestParam String endDate){auth.admin(r);return Api.ok(stats.overview(startDate,endDate));}
    @GetMapping("/stats/orders") Api orders(HttpServletRequest r,@RequestParam String startDate,@RequestParam String endDate,@RequestParam(defaultValue="") String type){auth.admin(r);return Api.ok(stats.orders(startDate,endDate,type));}
    @GetMapping("/stats/users") Api users(HttpServletRequest r,@RequestParam String startDate,@RequestParam String endDate){auth.admin(r);return Api.ok(stats.users(startDate,endDate));}
    @GetMapping("/stats/hot-spots") Api hot(HttpServletRequest r,@RequestParam(defaultValue="30") int days,@RequestParam(defaultValue="10") int limit){auth.admin(r);return Api.ok(stats.hot(days,limit));}
    @GetMapping("/operation-logs") Api logs(HttpServletRequest r,@RequestParam(defaultValue="1") int page,@RequestParam(defaultValue="10") int size,@RequestParam(defaultValue="") String adminId,@RequestParam(defaultValue="") String action,@RequestParam(defaultValue="") String targetType,@RequestParam(defaultValue="") String startDate,@RequestParam(defaultValue="") String endDate,@RequestParam(defaultValue="") String orderNo){auth.admin(r);return Api.ok(stats.logs(page,size,adminId,action,targetType,startDate,endDate,orderNo));}
}
