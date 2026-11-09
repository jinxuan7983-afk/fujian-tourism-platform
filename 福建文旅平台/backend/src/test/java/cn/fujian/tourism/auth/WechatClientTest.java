package cn.fujian.tourism.auth;

import cn.fujian.tourism.common.Problem;
import java.io.IOException;
import java.net.http.*;
import java.time.Duration;
import org.junit.jupiter.api.*;
import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;

class WechatClientTest {
    HttpClient http=mock(HttpClient.class);
    WechatClient client=new WechatClient("fixture-app-id","fixture-secret-only",http);
    @SuppressWarnings("unchecked") void response(int status,String body)throws Exception {
        HttpResponse<String> response=mock(HttpResponse.class);when(response.statusCode()).thenReturn(status);when(response.body()).thenReturn(body);
        when(http.send(any(),any(HttpResponse.BodyHandler.class))).thenReturn(response);
    }
    @Test void sendsOnlyServerCredentialsToFixedWechatEndpoint()throws Exception {
        response(200,"{\"openid\":\"oFixture\",\"session_key\":\"never-return-this\"}");
        assertEquals("oFixture",client.exchange("code&special"));
        var request=org.mockito.ArgumentCaptor.forClass(HttpRequest.class);verify(http).send(request.capture(),any());
        assertEquals("api.weixin.qq.com",request.getValue().uri().getHost());assertEquals("https",request.getValue().uri().getScheme());
        assertTrue(request.getValue().uri().getRawQuery().contains("js_code=code%26special"));
        assertEquals(Duration.ofSeconds(8),request.getValue().timeout().orElseThrow());
    }
    @Test void missingCredentialsDoNotMakeNetworkCall() {
        assertEquals(503,assertThrows(Problem.class,()->new WechatClient("id","",http).exchange("code")).status);verifyNoInteractions(http);
    }
    @Test void invalidAndReusedCodesReturnSanitized401()throws Exception {
        for(int code:new int[]{40029,40163}){response(200,"{\"errcode\":"+code+",\"errmsg\":\"fixture-secret-only\"}");var error=assertThrows(Problem.class,()->client.exchange("private-code"));assertEquals(401,error.status);assertFalse(error.getMessage().contains("fixture"));assertNull(error.getCause());}
    }
    @Test void throttlingIsRetryable()throws Exception {
        response(200,"{\"errcode\":45011}");assertEquals(429,assertThrows(Problem.class,()->client.exchange("code")).status);
    }
    @Test void badJsonMissingOpenidHttpFailureAndWechatErrorsAreUnavailable()throws Exception {
        for(String body:new String[]{"<bad>","null","[]","{}","{\"openid\":12}","{\"openid\":\"\"}","{\"errcode\":40125,\"errmsg\":\"fixture-secret-only\"}"}){
            response(200,body);var error=assertThrows(Problem.class,()->client.exchange("code"));assertEquals(503,error.status);assertNull(error.getCause());assertFalse(error.getMessage().contains("fixture"));
        }
        response(502,"upstream private url");assertEquals(503,assertThrows(Problem.class,()->client.exchange("code")).status);
    }
    @Test @SuppressWarnings("unchecked") void timeoutAndTransportErrorsNeverExposeRequestUri()throws Exception {
        when(http.send(any(),any(HttpResponse.BodyHandler.class))).thenThrow(new HttpTimeoutException("secret url"));
        var timeout=assertThrows(Problem.class,()->client.exchange("code"));assertEquals(504,timeout.status);assertNull(timeout.getCause());
        when(http.send(any(),any(HttpResponse.BodyHandler.class))).thenThrow(new IOException("secret url"));
        var unavailable=assertThrows(Problem.class,()->client.exchange("code"));assertEquals(503,unavailable.status);assertNull(unavailable.getCause());
    }
}
