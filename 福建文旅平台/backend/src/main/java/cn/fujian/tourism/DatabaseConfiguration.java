package cn.fujian.tourism;

import org.apache.ibatis.session.SqlSessionFactory;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.jdbc.core.JdbcTemplate;

@Configuration
public class DatabaseConfiguration {
    @Bean
    JdbcTemplate jdbcTemplate(SqlSessionFactory sessionFactory) {
        // FlexTransactionManager通过FlexDataSource管理连接；不能让JDBC绕过它使用底层连接池。
        return new JdbcTemplate(sessionFactory.getConfiguration().getEnvironment().getDataSource());
    }
}
