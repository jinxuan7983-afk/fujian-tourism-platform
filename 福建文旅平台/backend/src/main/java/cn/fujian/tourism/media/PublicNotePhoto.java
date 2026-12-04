package cn.fujian.tourism.media;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import java.util.Set;
import java.util.zip.CRC32;

/** Keeps compressed pixels, color information and EXIF orientation in the public picture.
 * Other EXIF fields, XMP, comments and embedded thumbnails are omitted. */
final class PublicNotePhoto {
    private static final byte[] JPEG_ICC = "ICC_PROFILE\0".getBytes(StandardCharsets.US_ASCII);
    private PublicNotePhoto() {}
    static byte[] render(byte[] image,String mime) throws IOException {
        return switch(mime) {
            case "image/jpeg" -> jpeg(image);
            case "image/png" -> png(image);
            case "image/webp" -> webp(image);
            default -> throw new IOException("不支持的游记图片格式");
        };
    }

    private static void require(boolean valid) throws IOException {
        if(!valid)throw new IOException("游记图片数据不完整");
    }
    private static String tag(byte[] bytes,int offset) {
        return new String(bytes,offset,4,StandardCharsets.US_ASCII);
    }
    private static int integer(byte[] bytes,int offset,ByteOrder order) {
        return ByteBuffer.wrap(bytes,offset,4).order(order).getInt();
    }
    private static byte[] intBytes(int value,ByteOrder order) {
        return ByteBuffer.allocate(4).order(order).putInt(value).array();
    }
    private static byte[] cleanExif(byte[] bytes,int start,int length) {
        if(length>=6 && tag(bytes,start).equals("Exif") && bytes[start+4]==0 && bytes[start+5]==0){start+=6;length-=6;}
        if(length<8)return null;
        ByteBuffer tiff=ByteBuffer.wrap(bytes,start,length).slice();
        if(tiff.getShort(0)==0x4949)tiff.order(ByteOrder.LITTLE_ENDIAN);
        else if(tiff.getShort(0)!=0x4d4d)return null;
        if(tiff.getShort(2)!=42)return null;
        int ifd=tiff.getInt(4);
        if(ifd<8 || ifd>length-2)return null;
        int entries=Short.toUnsignedInt(tiff.getShort(ifd));
        for(int i=0;i<entries;i++) {
            int pos=ifd+2+i*12;
            if(pos>length-12)break;
            if(tiff.getShort(pos)!=0x112 || tiff.getShort(pos+2)!=3 || tiff.getInt(pos+4)!=1)continue;
            short orientation=tiff.getShort(pos+8);
            if(orientation<2 || orientation>8)return null;
            return ByteBuffer.allocate(26).putShort((short)0x4d4d).putShort((short)42).putInt(8)
                    .putShort((short)1).putShort((short)0x112).putShort((short)3).putInt(1)
                    .putShort(orientation).putShort((short)0).putInt(0).array();
        }
        return null;
    }

    private static byte[] jpeg(byte[] src) throws IOException {
        require(src.length>3 && src[0]==(byte)0xff && src[1]==(byte)0xd8);
        var out=new ByteArrayOutputStream(src.length);
        out.write(src,0,2);
        int pos=2;
        while(pos<src.length) {
            require(src[pos]==(byte)0xff);
            while(pos<src.length && src[pos]==(byte)0xff)pos++;
            require(pos<src.length);
            int marker=src[pos++]&255;
            if(marker==0xd9){out.write(255);out.write(marker);return out.toByteArray();}
            require(pos<=src.length-2);
            int len=((src[pos]&255)<<8)|(src[pos+1]&255);
            require(len>=2 && len<=src.length-pos);
            if(marker==0xe1 && len>=8 && tag(src,pos+2).equals("Exif")) {
                byte[] exif=cleanExif(src,pos+2,len-2);
                if(exif!=null) {
                    out.write(255);out.write(marker);out.write(0);out.write(8+exif.length);
                    out.writeBytes(new byte[]{69,120,105,102,0,0});out.writeBytes(exif);
                }
            } else if(marker==0xe2 && len>=16 && Arrays.equals(src,pos+2,pos+2+JPEG_ICC.length,JPEG_ICC,0,JPEG_ICC.length)) {
                out.write(255);out.write(marker);out.write(src,pos,len);
            } else if(marker==0xee && len==14 && tag(src,pos+2).equals("Adob") && src[pos+6]=='e') {
                // Adobe APP14 color transform affects CMYK JPEG decoding.
                out.write(255);out.write(marker);out.write(src,pos,len);
            } else if((marker<0xe0 || marker>0xef) && marker!=0xfe) {
                out.write(255);out.write(marker);out.write(src,pos,len);
            }
            pos+=len;
            if(marker==0xda) {
                int start=pos;
                while(pos<src.length-1) {
                    if(src[pos]!=(byte)0xff){pos++;continue;}
                    int next=pos+1;
                    while(next<src.length && src[next]==(byte)0xff)next++;
                    require(next<src.length);
                    int value=src[next]&255;
                    if(value!=0 && !(value>=0xd0 && value<=0xd7))break;
                    pos=next+1;
                }
                out.write(src,start,pos-start);
            }
        }
        throw new IOException("游记 JPEG 缺少结束标志");
    }

    private static final Set<String> PNG_CHUNKS=Set.of("IHDR","PLTE","IDAT","IEND","tRNS","sRGB","gAMA","cHRM","iCCP","acTL","fcTL","fdAT");
    private static byte[] png(byte[] src) throws IOException {
        byte[] signature={(byte)137,80,78,71,13,10,26,10};
        require(src.length>=8 && Arrays.equals(src,0,8,signature,0,8));
        var out=new ByteArrayOutputStream(src.length);out.writeBytes(signature);
        for(int pos=8;pos<=src.length-12;) {
            int size=integer(src,pos,ByteOrder.BIG_ENDIAN);
            require(size>=0 && size<=src.length-pos-12);
            String type=tag(src,pos+4);
            if(PNG_CHUNKS.contains(type))out.write(src,pos,12+size);
            else if(type.equals("eXIf")) {
                byte[] exif=cleanExif(src,pos+8,size);
                if(exif!=null) {
                    out.writeBytes(intBytes(exif.length,ByteOrder.BIG_ENDIAN));out.write(src,pos+4,4);out.writeBytes(exif);
                    CRC32 crc=new CRC32();crc.update(src,pos+4,4);crc.update(exif);
                    out.writeBytes(intBytes((int)crc.getValue(),ByteOrder.BIG_ENDIAN));
                }
            }
            if(type.equals("IEND"))return out.toByteArray();
            pos+=12+size;
        }
        throw new IOException("游记 PNG 缺少结束标志");
    }

    private static byte[] webp(byte[] src) throws IOException {
        require(src.length>=12 && tag(src,0).equals("RIFF") && tag(src,8).equals("WEBP"));
        int riff=integer(src,4,ByteOrder.LITTLE_ENDIAN);
        require(riff>=4 && riff<=src.length-8);
        int end=riff+8;
        var chunks=new ByteArrayOutputStream(src.length);
        int flags=-1;
        boolean hasProfile=false;
        byte[] orientation=null;
        for(int pos=12;pos<end;) {
            require(pos<=end-8);
            int size=integer(src,pos+4,ByteOrder.LITTLE_ENDIAN);
            require(size>=0 && size<=end-pos-8 && (size&1)<=end-pos-8-size);
            String type=tag(src,pos);
            int padded=size+(size&1);
            if(type.equals("VP8X") || type.equals("VP8L") || type.equals("VP8 ") || type.equals("ALPH") || type.equals("ICCP")) {
                if(type.equals("VP8X")){require(size==10 && flags<0 && (src[pos+8]&2)==0);flags=chunks.size()+8;}
                if(type.equals("ICCP"))hasProfile=true;
                chunks.write(src,pos,8+size);if((size&1)!=0)chunks.write(0);
            } else if(type.equals("EXIF"))orientation=cleanExif(src,pos+8,size);
            pos+=8+padded;
        }
        if(orientation!=null && flags>=0) {
            chunks.writeBytes("EXIF".getBytes(StandardCharsets.US_ASCII));
            chunks.writeBytes(intBytes(orientation.length,ByteOrder.LITTLE_ENDIAN));chunks.writeBytes(orientation);
        }
        byte[] data=chunks.toByteArray();
        if(flags>=0)data[flags]=(byte)((data[flags]&0x10)|(orientation==null?0:0x08)|(hasProfile?0x20:0));
        var out=new ByteArrayOutputStream(data.length+12);
        out.writeBytes("RIFF".getBytes(StandardCharsets.US_ASCII));out.writeBytes(intBytes(data.length+4,ByteOrder.LITTLE_ENDIAN));
        out.writeBytes("WEBP".getBytes(StandardCharsets.US_ASCII));out.writeBytes(data);return out.toByteArray();
    }
}
