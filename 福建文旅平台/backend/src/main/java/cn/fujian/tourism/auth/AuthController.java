package cn.fujian.tourism.auth;

import cn.fujian.tourism.common.Api;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.validation.Valid;
import jakarta.validation.constraints.*;
import java.util.Map;
import org.springframework.web.bind.annotation.*;

@RestController
@RequestMapping("/api/v1/admin")
public class AuthController {
    private final AuthService auth;
    public AuthController(AuthService auth) { this.auth=auth; }
    public record Login(@NotBlank @Size(max=32) String username,@NotBlank @Size(max=72) String password) {}
    public record PasswordChange(@NotBlank @Size(max=72) String oldPassword,@NotBlank @Size(min=8,max=72) String newPassword) {}
    @PostMapping("/auth/login") Api login(@Valid @RequestBody Login in) { return Api.ok(auth.login(in.username(),in.password())); }
    @GetMapping("/me") Api me(HttpServletRequest r) { return Api.ok(AuthService.profile(auth.admin(r))); }
    @PostMapping("/auth/logout") Api logout(HttpServletRequest r) { auth.logout(r);return Api.ok(Map.of("acknowledged",true)); }
    @PostMapping("/me/password") Api password(HttpServletRequest r,@Valid @RequestBody PasswordChange in) { auth.changePassword(r,in.oldPassword(),in.newPassword());return Api.ok(Map.of("acknowledged",true)); }
}
