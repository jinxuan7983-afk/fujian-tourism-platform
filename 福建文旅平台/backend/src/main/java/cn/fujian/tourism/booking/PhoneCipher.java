package cn.fujian.tourism.booking;

import java.nio.charset.StandardCharsets;
import java.security.SecureRandom;
import java.util.*;
import javax.crypto.Cipher;
import javax.crypto.spec.GCMParameterSpec;
import javax.crypto.spec.SecretKeySpec;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;

@Component
public class PhoneCipher {
    private final byte[] key;
    public PhoneCipher(@Value("${app.order-phone-key:}") String encoded) {
        key=encoded.isBlank()?null:Base64.getDecoder().decode(encoded);
        if(key!=null && key.length!=32)throw new IllegalStateException("ORDER_PHONE_KEY必须是32字节密钥的Base64编码");
    }
    private Cipher cipher(int mode,byte[] nonce,String order,long user) throws Exception {
        if(key==null)throw new IllegalStateException("请在服务端配置独立ORDER_PHONE_KEY");
        var cipher=Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(mode,new SecretKeySpec(key,"AES"),new GCMParameterSpec(128,nonce));
        cipher.updateAAD(("v1:"+order+":"+user).getBytes(StandardCharsets.UTF_8));return cipher;
    }
    public byte[] encrypt(String value,String order,long user) {
        try {byte[] nonce=new byte[12];new SecureRandom().nextBytes(nonce);byte[] encrypted=cipher(Cipher.ENCRYPT_MODE,nonce,order,user).doFinal(value.getBytes(StandardCharsets.UTF_8));byte[] result=Arrays.copyOf(nonce,nonce.length+encrypted.length);System.arraycopy(encrypted,0,result,nonce.length,encrypted.length);return result;}
        catch(Exception e){throw new IllegalStateException("联系人加密失败",e);}
    }
    public String decrypt(byte[] value,String version,String order,long user) {
        try {if(!"v1".equals(version)||value.length<28)throw new IllegalArgumentException();return new String(cipher(Cipher.DECRYPT_MODE,Arrays.copyOf(value,12),order,user).doFinal(Arrays.copyOfRange(value,12,value.length)),StandardCharsets.UTF_8);}
        catch(Exception e){throw new IllegalStateException("联系人解密失败，请核对服务端密钥版本",e);}
    }
}
