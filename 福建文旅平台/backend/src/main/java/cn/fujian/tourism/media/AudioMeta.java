package cn.fujian.tourism.media;

import cn.fujian.tourism.common.Problem;
import java.nio.charset.StandardCharsets;
import java.util.Set;

/**
 * 音频真实类型识别与时长读取。仅依据文件内容判断，不信任扩展名与客户端MIME；
 * 支持MP3（逐帧累加）与M4A（moov/mvhd），任一项无法解析即拒绝，避免伪装文件入库。
 */
public final class AudioMeta {
    public record Meta(String mime,int durationSeconds) {}
    private static final int[] MP3_BITRATE_V1_L3={0,32,40,48,56,64,80,96,112,128,160,192,224,256,320,0};
    private static final int[] MP3_BITRATE_V2_L3={0,8,16,24,32,40,48,56,64,80,96,112,128,144,160,0};
    private static final int[] MP3_RATE_V1={44100,48000,32000,0};
    private static final int[] MP3_RATE_V2={22050,24000,16000,0};
    private static final int[] MP3_RATE_V25={11025,12000,8000,0};
    private static final Set<String> MP4_BRANDS=Set.of("M4A ","mp42","isom","iso2","qt  ");

    private AudioMeta() {}

    public static Meta inspect(byte[] data) {
        if(data.length<128)throw unsupported();
        if(isMp4(data))return new Meta("audio/mp4",mp4Seconds(data));
        if(isMp3(data))return new Meta("audio/mpeg",mp3Seconds(data));
        throw unsupported();
    }
    private static Problem unsupported() { return new Problem(415,"UNSUPPORTED_MEDIA_TYPE","支持真实MP3或M4A音频文件"); }
    private static boolean isMp4(byte[] d) {
        return d.length>12 && new String(d,4,4,StandardCharsets.US_ASCII).equals("ftyp")
            && MP4_BRANDS.contains(new String(d,8,4,StandardCharsets.US_ASCII));
    }
    private static boolean isMp3(byte[] d) {
        if(d.length>3 && d[0]=='I' && d[1]=='D' && d[2]=='3')return true;
        return d.length>4 && (d[0]&0xFF)==0xFF && (d[1]&0xE0)==0xE0;
    }

    /** 跳过ID3v2标签后逐帧累加采样，再除以采样率；不依赖比特率表推算，VBR同样准确。 */
    private static int mp3Seconds(byte[] d) {
        int pos=0;
        int frames=0;long samples=0;int sampleRate=0;
        while(pos+4<=d.length) {
            if(d[pos]=='I' && d[pos+1]=='D' && d[pos+2]=='3') {
                if(pos+10>d.length)break;
                int size=((d[pos+6]&0x7F)<<21)|((d[pos+7]&0x7F)<<14)|((d[pos+8]&0x7F)<<7)|(d[pos+9]&0x7F);
                pos+=10+size+(((d[pos+5]&0x10)!=0)?10:0);
                continue;
            }
            int header=((d[pos]&0xFF)<<24)|((d[pos+1]&0xFF)<<16)|((d[pos+2]&0xFF)<<8)|(d[pos+3]&0xFF);
            if((header&0xFFE00000)!=0xFFE00000)break;
            int version=(header>>>19)&3;int layer=(header>>>17)&3;
            int bitrateIndex=(header>>>12)&0xF;int rateIndex=(header>>>10)&3;int padding=(header>>>9)&1;
            if(version==1 || layer!=1 || bitrateIndex==0 || bitrateIndex==15 || rateIndex==3)break;
            int rate=version==3?MP3_RATE_V1[rateIndex]:version==2?MP3_RATE_V2[rateIndex]:MP3_RATE_V25[rateIndex];
            int bitrate=(version==3?MP3_BITRATE_V1_L3:MP3_BITRATE_V2_L3)[bitrateIndex];
            if(rate==0 || bitrate==0)break;
            int length=(version==3?(144000*bitrate)/rate:(72000*bitrate)/rate)+padding;
            if(length<=4 || pos+length>d.length)break;
            if(sampleRate==0)sampleRate=rate;
            samples+=version==3?1152:576;frames++;pos+=length;
        }
        if(frames<3 || sampleRate==0)throw unsupported();
        long seconds=Math.round((double)samples/sampleRate);
        return checked(seconds);
    }

    /** 在MP4盒子中定位moov/mvhd，用timescale换算时长。 */
    private static int mp4Seconds(byte[] d) {
        Box mvhd=find(d,0,d.length,"moov",0);
        if(mvhd==null)throw unsupported();
        Box head=find(d,mvhd.payloadStart,mvhd.end,"mvhd",1);
        if(head==null)throw unsupported();
        int p=head.payloadStart;
        if(p+4>head.end)throw unsupported();
        int version=d[p]&0xFF;long timescale;long duration;
        if(version==1) {
            if(p+32>head.end)throw unsupported();
            timescale=uint32(d,p+20);duration=uint64(d,p+24,head.end);
        }else {
            if(p+20>head.end)throw unsupported();
            timescale=uint32(d,p+12);duration=uint32(d,p+16);
        }
        if(timescale<=0 || duration<=0)throw unsupported();
        return checked(Math.round((double)duration/timescale));
    }
    private record Box(int payloadStart,int end) {}
    private static Box find(byte[] d,int from,int to,String type,int depth) {
        if(depth>4)return null;
        int pos=from;
        while(pos+8<=to) {
            long size=uint32(d,pos);String kind=new String(d,pos+4,4,StandardCharsets.US_ASCII);
            long boxEnd=size==0?to:pos+size;
            if(size==1) { if(pos+16>to)return null; boxEnd=uint64(d,pos+8,to); }
            if(boxEnd<pos+8 || boxEnd>to)return null;
            if(kind.equals(type))return new Box(pos+(size==1?16:8),(int)boxEnd);
            if(kind.equals("moov") || kind.equals("trak") || kind.equals("mdia") || kind.equals("minf") || kind.equals("stbl")) {
                Box found=find(d,pos+(size==1?16:8),(int)boxEnd,type,depth+1);
                if(found!=null)return found;
            }
            pos=(int)boxEnd;
        }
        return null;
    }
    private static long uint32(byte[] d,int p) { return ((long)(d[p]&0xFF)<<24)|((d[p+1]&0xFF)<<16)|((d[p+2]&0xFF)<<8)|(d[p+3]&0xFF); }
    private static long uint64(byte[] d,int p,int end) {
        if(p+8>end)throw unsupported();
        long value=0;for(int i=0;i<8;i++)value=(value<<8)|(d[p+i]&0xFF);
        if(value<0)throw unsupported();return value;
    }
    private static int checked(long seconds) {
        if(seconds<=0)throw unsupported();
        if(seconds>1800)throw new Problem(400,"INVALID_ARGUMENT","讲解音频不能超过30分钟");
        return (int)seconds;
    }
}
