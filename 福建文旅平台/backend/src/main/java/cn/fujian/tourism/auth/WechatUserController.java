package cn.fujian.tourism.auth;

import cn.fujian.tourism.common.Api;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.validation.Valid;
import jakarta.validation.constraints.*;
import java.util.Map;
import org.springframework.web.bind.annotation.*;

@RestController
@RequestMapping("/api/v1")
public class WechatUserController {
    private final WechatUserService users;private final AuthService auth;
    public WechatUserController(WechatUserService users,AuthService auth){this.users=users;this.auth=auth;}
    public record WechatLogin(@NotBlank @Size(max=256) String code) {}
    public record ProfileWrite(@Size(min=1,max=32) String nickname,String avatarAssetId) {}
    @PostMapping("/auth/wechat") Api login(@Valid @RequestBody WechatLogin in){return Api.ok(users.login(in.code()));}
    @GetMapping("/me") Api me(HttpServletRequest request){return Api.ok(users.me(request));}
    @PatchMapping("/me") Api update(HttpServletRequest request,@Valid @RequestBody ProfileWrite in){return Api.ok(users.update(request,in.nickname(),in.avatarAssetId()));}
    @PostMapping("/auth/logout") Api logout(HttpServletRequest request){auth.logout(request,"USER");return Api.ok(Map.of("acknowledged",true));}
}
