package cn.fujian.tourism;

import cn.fujian.tourism.auth.AuthService;
import cn.fujian.tourism.catalog.CatalogService;
import cn.fujian.tourism.common.Api;
import java.util.*;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.ApplicationArguments;
import org.springframework.boot.ApplicationRunner;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Transactional;

@Component
public class Bootstrap implements ApplicationRunner {
    private final JdbcTemplate db;private final CatalogService catalog;private final AuthService auth;
    private final String username,password;
    public Bootstrap(JdbcTemplate db,CatalogService catalog,AuthService auth,@Value("${app.bootstrap-admin}") String username,@Value("${app.bootstrap-password}") String password){this.db=db;this.catalog=catalog;this.auth=auth;this.username=username;this.password=password;}
    @Override @Transactional public void run(ApplicationArguments args){
        if(db.queryForObject("SELECT COUNT(*) FROM admin_user",Integer.class)==0){
            if(password.length()<12 || password.length()>72)throw new IllegalStateException("首次启动需提供12至72字符的BOOTSTRAP_PASSWORD");
            db.update("INSERT INTO admin_user(username,password_hash,display_name,created_at,updated_at) VALUES (?,?,?,?,?)",username.toLowerCase(Locale.ROOT),auth.hashPassword(password),"文旅管理员",Api.now(),Api.now());
        }
        // 只初始化分类与标签，不伪造真实景点、价格或微信身份。
        if(db.queryForObject("SELECT COUNT(*) FROM scenic_category",Integer.class)==0){
            int order=0;for(String name:List.of("自然风光","历史人文","非遗文化"))db.update("INSERT INTO scenic_category(name,sort_order,created_at,updated_at) VALUES (?,?,?,?)",name,++order,Api.now(),Api.now());
        }
        if(db.queryForObject("SELECT COUNT(*) FROM resource_tag",Integer.class)==0)
            for(String name:List.of("山海风光","闽都文化","世遗探访","亲子出游"))db.update("INSERT INTO resource_tag(name,created_at,updated_at) VALUES (?,?,?)",name,Api.now(),Api.now());
    }
}
