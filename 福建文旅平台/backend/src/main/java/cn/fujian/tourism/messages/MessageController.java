package cn.fujian.tourism.messages;

import cn.fujian.tourism.auth.AuthService;
import cn.fujian.tourism.common.Api;
import cn.fujian.tourism.common.Problem;
import jakarta.servlet.http.HttpServletRequest;
import java.util.Map;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

@RestController
public class MessageController {
    private final AuthService auth;
    private final JdbcTemplate db;

    public MessageController(AuthService auth, JdbcTemplate db) {
        this.auth = auth;
        this.db = db;
    }

    // 只返回本人的事件摘要，不携带联系方式、审核人、内部备注或原始订单快照。
    private static final String FEED = """
        SELECT 'ORDER' kind,e.id event_id,o.order_no target,e.action action,e.created_at happened_at,0 revision
        FROM booking_order o JOIN order_event e ON e.order_id=o.id WHERE o.user_id=?
        UNION ALL
        SELECT 'NOTE',n.id,CAST(n.id AS CHAR),n.status,n.reviewed_at,n.version
        FROM travel_note n WHERE n.user_id=? AND n.reviewed_at IS NOT NULL
            AND n.status IN ('PUBLISHED','REJECTED','HIDDEN')
        """;

    @GetMapping("/api/v1/me/messages")
    @Transactional(readOnly=true, isolation=Isolation.REPEATABLE_READ)
    public Api messages(HttpServletRequest request, @RequestParam(defaultValue="1") int page,
                        @RequestParam(defaultValue="10") int size) {
        long owner = AuthService.id(auth.user(request));
        if (page < 1 || page > 100000 || size < 1 || size > 50) throw Problem.invalid("分页范围不正确");
        var total = db.queryForObject("SELECT COUNT(*) FROM (" + FEED + ") feed", Long.class, owner, owner);
        var items = db.queryForList(FEED + " ORDER BY happened_at DESC,kind,event_id DESC LIMIT ? OFFSET ?",
                owner, owner, size, (page - 1) * size).stream().map(row -> Map.of(
                    "id",row.get("kind") + "-" + row.get("event_id") + "-" + row.get("revision"),
                    "kind",row.get("kind"), "target",row.get("target").toString(),
                    "action",row.get("action"), "createdAt",Api.date(row.get("happened_at"))
                )).toList();
        return Api.ok(Map.of("items",items, "total",total, "page",page, "size",size));
    }
}
