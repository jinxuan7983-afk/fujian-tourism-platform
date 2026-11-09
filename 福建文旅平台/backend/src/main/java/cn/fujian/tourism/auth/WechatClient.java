package cn.fujian.tourism.auth;

import cn.fujian.tourism.common.Problem;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.io.IOException;
import java.net.URI;
import java.net.URLEncoder;
import java.net.http.*;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;

@Component
public class WechatClient implements WechatGateway {
    private final String appId,secret;
    private final HttpClient client;
    private final ObjectMapper json=new ObjectMapper();
    @org.springframework.beans.factory.annotation.Autowired
    public WechatClient(@Value("${app.wechat-app-id:}") String appId,@Value("${app.wechat-app-secret:}") String secret) {
        this(appId,secret,HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(3)).followRedirects(HttpClient.Redirect.NEVER).build());
    }
    WechatClient(String appId,String secret,HttpClient client) {this.appId=appId;this.secret=secret;this.client=client;}
    public String exchange(String code) {
        if(appId.isBlank() || secret.isBlank())throw new Problem(503,"UPSTREAM_UNAVAILABLE","微信登录尚未配置，请联系管理员");
        try {
            String query="appid="+encode(appId)+"&secret="+encode(secret)+"&js_code="+encode(code)+"&grant_type=authorization_code";
            var request=HttpRequest.newBuilder(URI.create("https://api.weixin.qq.com/sns/jscode2session?"+query)).timeout(Duration.ofSeconds(8)).GET().build();
            var response=client.send(request,HttpResponse.BodyHandlers.ofString(StandardCharsets.UTF_8));
            if(response.statusCode()!=200 || response.body()==null || response.body().length()>8192)throw unavailable();
            var data=json.readTree(response.body());
            if(data==null || !data.isObject())throw unavailable();
            int error=data.path("errcode").asInt(0);
            if(error==40029 || error==40163)throw new Problem(401,"UNAUTHENTICATED","微信登录凭证已失效，请重新登录");
            if(error==45011 || error==40226)throw new Problem(429,"RATE_LIMITED","微信登录暂时受限，请稍后重试");
            if(error!=0)throw unavailable();
            var openid=data.get("openid");
            if(openid==null || !openid.isTextual() || openid.asText().isBlank() || openid.asText().length()>64)throw unavailable();
            // 不保留、返回或记录微信session_key、unionid、code及带密钥的请求URL。
            return openid.asText();
        } catch(HttpTimeoutException e) {throw new Problem(504,"UPSTREAM_TIMEOUT","微信登录响应超时，请重试");}
        catch(IOException e) {throw unavailable();}
        catch(InterruptedException e) {Thread.currentThread().interrupt();throw unavailable();}
    }
    private static String encode(String value) {return URLEncoder.encode(value,StandardCharsets.UTF_8);}
    private static Problem unavailable() {return new Problem(503,"UPSTREAM_UNAVAILABLE","微信登录暂不可用，请稍后重试");}
}
