package cn.fujian.tourism.users;

import cn.fujian.tourism.auth.AuthService;
import cn.fujian.tourism.common.Api;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.validation.Valid;
import org.springframework.web.bind.annotation.*;

@RestController
@RequestMapping("/api/v1/admin/users")
public class AdminUserController {
    private final AdminUserService users;private final AuthService auth;
    public AdminUserController(AdminUserService users,AuthService auth){this.users=users;this.auth=auth;}
    @GetMapping Api list(HttpServletRequest r,@RequestParam(defaultValue="1") int page,@RequestParam(defaultValue="10") int size,@RequestParam(defaultValue="") String keyword,@RequestParam(defaultValue="") String status){return Api.ok(users.list(AuthService.id(auth.admin(r)),page,size,keyword,status));}
    @GetMapping("/{id}") Api detail(@PathVariable String id,HttpServletRequest r){return Api.ok(users.detail(id,AuthService.id(auth.admin(r))));}
    @PatchMapping("/{id}/status") Api status(@PathVariable String id,@Valid @RequestBody AdminUserService.StatusWrite in,HttpServletRequest r){return Api.ok(users.status(id,in,AuthService.id(auth.admin(r))));}
}
