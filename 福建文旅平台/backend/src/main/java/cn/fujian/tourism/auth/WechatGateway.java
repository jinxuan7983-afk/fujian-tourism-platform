package cn.fujian.tourism.auth;

public interface WechatGateway {
    String exchange(String code);
}
