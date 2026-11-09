package cn.fujian.tourism;

import cn.fujian.tourism.auth.AuthService;
import cn.fujian.tourism.catalog.CatalogService;
import cn.fujian.tourism.common.Audit;
import java.util.UUID;
import org.apache.ibatis.session.SqlSessionFactory;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfSystemProperty;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.mock.web.MockHttpServletRequest;
import org.springframework.test.context.bean.override.mockito.MockitoSpyBean;
import org.springframework.transaction.support.TransactionTemplate;
import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;

@SpringBootTest(webEnvironment=SpringBootTest.WebEnvironment.NONE)
@EnabledIfSystemProperty(named="database.tests", matches="true")
class DatabaseTransactionTest {
    @Autowired JdbcTemplate db;
    @Autowired SqlSessionFactory sessionFactory;
    @Autowired TransactionTemplate tx;
    @Autowired AuthService auth;
    @Autowired CatalogService catalog;
    @MockitoSpyBean Audit audit;

    @Test void jdbcAndMapperShareTheTransactionDataSource() {
        assertSame(sessionFactory.getConfiguration().getEnvironment().getDataSource(),db.getDataSource());
        tx.execute(status->{
            assertEquals(0,db.queryForObject("SELECT @@autocommit",Integer.class));
            long connection=db.queryForObject("SELECT CONNECTION_ID()",Long.class);
            assertEquals(connection,db.queryForObject("SELECT CONNECTION_ID()",Long.class));
            return null;
        });
    }

    @Test void jdbcWriteActuallyRollsBack() {
        String name="tx_"+UUID.randomUUID().toString().substring(0,8);
        tx.execute(status->{
            db.update("INSERT INTO resource_tag(name,status,created_at,updated_at) VALUES (?,'ENABLED',NOW(),NOW())",name);
            status.setRollbackOnly();
            return null;
        });
        assertEquals(0,db.queryForObject("SELECT COUNT(*) FROM resource_tag WHERE name=?",Integer.class,name));
    }

    @Test void auditFailureRollsBackPasswordAndSessionRevocationTogether() {
        String username="tx_password_"+UUID.randomUUID().toString().substring(0,8);
        String old="FixtureOnly_12345678",hash=auth.hashPassword(old);
        db.update("INSERT INTO admin_user(username,password_hash,display_name,status,created_at,updated_at) VALUES (?,?,'事务回滚夹具','ENABLED',NOW(),NOW())",username,hash);
        long adminId=db.queryForObject("SELECT id FROM admin_user WHERE username=?",Long.class,username);
        try {
            String token=(String)auth.login(username,old).get("token");
            var request=new MockHttpServletRequest();request.addHeader("Authorization","Bearer "+token);
            doThrow(new IllegalStateException("测试注入审计失败")).when(audit).write(anyLong(),anyString(),anyString(),anyString(),any(),any(),any());
            assertThrows(IllegalStateException.class,()->auth.changePassword(request,old,"Replacement123"));
            assertEquals(hash,db.queryForObject("SELECT password_hash FROM admin_user WHERE id=?",String.class,adminId));
            assertEquals(1,db.queryForObject("SELECT COUNT(*) FROM auth_session WHERE admin_id=? AND revoked_at IS NULL",Integer.class,adminId));
            assertEquals(adminId,AuthService.id(auth.admin(request)));
        } finally {
            reset(audit);
            db.update("UPDATE admin_user SET status='DISABLED' WHERE id=?",adminId);
            db.update("UPDATE auth_session SET revoked_at=NOW() WHERE admin_id=? AND revoked_at IS NULL",adminId);
        }
    }

    @Test void annotationBasedCatalogWriteAlsoRollsBackOnAuditFailure() {
        String name="tx_catalog_"+UUID.randomUUID().toString().substring(0,8);
        try {
            doThrow(new IllegalStateException("测试注入审计失败")).when(audit).write(anyLong(),anyString(),anyString(),anyString(),any(),any(),any());
            var input=new CatalogService.TaxonomyWrite(name,null,"ENABLED",null);
            assertThrows(IllegalStateException.class,()->catalog.saveTaxonomy("tags",null,input,0));
            assertEquals(0,db.queryForObject("SELECT COUNT(*) FROM resource_tag WHERE name=?",Integer.class,name));
        } finally { reset(audit); }
    }
}
