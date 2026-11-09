package cn.fujian.tourism.auth;

import jakarta.servlet.http.*;
import org.springframework.context.annotation.Configuration;
import org.springframework.web.servlet.HandlerInterceptor;
import org.springframework.web.servlet.config.annotation.*;

@Configuration
public class AuthWebConfiguration implements WebMvcConfigurer {
    private final AuthService auth;
    public AuthWebConfiguration(AuthService auth){this.auth=auth;}
    @Override public void addInterceptors(InterceptorRegistry registry){
        registry.addInterceptor(new HandlerInterceptor(){
            @Override public boolean preHandle(HttpServletRequest request,HttpServletResponse response,Object handler){
                String path=request.getRequestURI();
                // 登录入口不要求旧会话；退出保留控制器对已撤销会话的幂等重放规则。
                if(path.equals("/api/v1/admin/auth/login") || path.equals("/api/v1/auth/wechat") || path.equals("/api/v1/admin/auth/logout") || path.equals("/api/v1/auth/logout") || path.startsWith("/api/v1/media/"))return true;
                if(path.startsWith("/api/v1/admin/"))auth.admin(request);
                else if(path.equals("/api/v1/me") || path.startsWith("/api/v1/me/") || path.equals("/api/v1/orders"))auth.user(request);
                // U33/U35与公开详情共用/notes前缀；写入仍须先认证，再解析和校验请求体。
                else if((request.getMethod().equals("PUT") && path.matches("/api/v1/notes/[^/]+/like"))
                    || (request.getMethod().equals("POST") && path.matches("/api/v1/notes/[^/]+/comments")))auth.user(request);
                else if(path.equals("/api/v1/assets") && request.getMethod().equals("POST"))auth.identity(request);
                else auth.validateOptional(request);
                return true;
            }
        }).addPathPatterns("/api/v1/**");
    }
}
