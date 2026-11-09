package cn.fujian.tourism.behavior;

import cn.fujian.tourism.common.Api;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.validation.Valid;
import org.springframework.web.bind.annotation.*;

@RestController
@RequestMapping("/api/v1/behaviors")
public class BehaviorController {
    private final BehaviorService behaviors;
    public BehaviorController(BehaviorService behaviors){this.behaviors=behaviors;}
    @PostMapping Api record(@Valid @RequestBody BehaviorService.Write in,HttpServletRequest request){return Api.ok(behaviors.record(in,request));}
}
