package cn.fujian.tourism.catalog;

import cn.fujian.tourism.common.BusinessClock;
import java.util.*;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.core.namedparam.NamedParameterJdbcTemplate;
import org.springframework.stereotype.Service;

/** 报价只覆盖已经筛选出的当前页，不在每张卡片上逐个查库存。 */
@Service
public class SpotOfferService {
    private final NamedParameterJdbcTemplate db;
    private final BusinessClock clock;
    private final int days;

    public SpotOfferService(JdbcTemplate db, BusinessClock clock, @Value("${app.booking-window-days:90}") int days) {
        this.db = new NamedParameterJdbcTemplate(db);
        this.clock = clock;
        this.days = days;
    }

    public void populate(List<Map<String,Object>> spots) {
        if (spots.isEmpty()) return;
        var byId = new HashMap<Long,Map<String,Object>>();
        for (var spot : spots) {
            spot.put("ticketAvailability","UNAVAILABLE");
            byId.put(CatalogService.id(spot.get("id").toString()),spot);
        }
        var today = clock.now().toLocalDate();
        db.query("""
            SELECT p.scenic_id,
                   MIN(CASE WHEN i.total_count>i.held_count+i.sold_count THEN i.price_cents END) price,
                   MIN(CASE WHEN i.total_count>i.held_count+i.sold_count THEN i.use_date END) next_date,
                   COUNT(i.id) open_days
            FROM ticket_product p
            LEFT JOIN ticket_inventory i ON i.ticket_product_id=p.id AND i.sale_status='OPEN'
                AND i.use_date>:today AND i.use_date<:end
            WHERE p.status='ENABLED' AND p.scenic_id IN (:ids)
            GROUP BY p.scenic_id
            """, Map.of("ids",byId.keySet(),"today",today,"end",today.plusDays(days)), row -> {
                var spot = byId.get(row.getLong("scenic_id"));
                var date = row.getDate("next_date");
                if (date != null) {
                    spot.put("startingPriceCents",row.getLong("price"));
                    spot.put("nextBookableDate",date.toString());
                    spot.put("ticketAvailability","AVAILABLE");
                } else if (row.getLong("open_days")>0) {
                    spot.put("ticketAvailability","SOLD_OUT");
                }
            });
    }
}
