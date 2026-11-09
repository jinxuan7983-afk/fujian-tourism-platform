package cn.fujian.tourism.common;

import java.time.*;
import org.slf4j.MDC;

public record Api(String code, String message, Object data, Object errorDetails, String requestId, OffsetDateTime serverTime) {
    public static final ZoneId ZONE = ZoneId.of("Asia/Shanghai");
    public static LocalDateTime now() { return LocalDateTime.now(ZONE); }
    public static Api ok(Object data) { return response("OK", "操作成功", data, null); }
    public static Api response(String code, String message, Object data, Object details) {
        return new Api(code, message, data, details, MDC.get("requestId"), OffsetDateTime.now(ZONE));
    }
    public static String date(Object value) {
        if (value == null) return null;
        if (value instanceof java.sql.Timestamp t) return t.toLocalDateTime().atZone(ZONE).toOffsetDateTime().toString();
        if (value instanceof LocalDateTime t) return t.atZone(ZONE).toOffsetDateTime().toString();
        return value.toString();
    }
}
