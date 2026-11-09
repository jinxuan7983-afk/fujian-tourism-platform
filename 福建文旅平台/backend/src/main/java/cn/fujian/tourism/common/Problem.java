package cn.fujian.tourism.common;

public class Problem extends RuntimeException {
    public final int status;
    public final String code;
    public final Object details;
    public Problem(int status, String code, String message) { this(status, code, message, null); }
    public Problem(int status, String code, String message, Object details) {
        super(message); this.status=status; this.code=code; this.details=details==null && "INVALID_ARGUMENT".equals(code)?java.util.Map.of("fieldErrors",java.util.List.of(java.util.Map.of("field","_request","message",message))):details;
    }
    public static Problem invalid(String message) { return new Problem(400,"INVALID_ARGUMENT",message,java.util.Map.of("fieldErrors",java.util.List.of(java.util.Map.of("field","_request","message",message)))); }
    public static Problem missing() { return new Problem(404,"NOT_FOUND","资源不存在或暂未公开"); }
}
