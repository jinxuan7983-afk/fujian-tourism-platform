package cn.fujian.tourism.common;

import com.fasterxml.jackson.databind.ObjectMapper;
import org.slf4j.MDC;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;

@Component
public class Audit {
    private final JdbcTemplate db; private final ObjectMapper json;
    public Audit(JdbcTemplate db,ObjectMapper json) { this.db=db;this.json=json; }
    public void write(long admin,String action,String type,String id,Object before,Object after,String reason) {
        try {
            db.update("INSERT INTO operation_log(admin_id,action,target_type,target_id,before_summary,after_summary,reason,request_id,created_at) VALUES (?,?,?,?,?,?,?,?,?)",admin,action,type,id,before==null?null:json.writeValueAsString(before),after==null?null:json.writeValueAsString(after),reason,MDC.get("requestId"),Api.now());
        } catch(com.fasterxml.jackson.core.JsonProcessingException e) { throw new IllegalStateException(e); }
    }
}
