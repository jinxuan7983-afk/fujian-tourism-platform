package cn.fujian.tourism;

import cn.fujian.tourism.auth.AuthService;
import cn.fujian.tourism.catalog.CatalogService;
import cn.fujian.tourism.common.*;
import cn.fujian.tourism.content.*;
import cn.fujian.tourism.media.*;
import com.fasterxml.jackson.databind.*;
import java.nio.file.*;
import java.time.*;
import java.util.*;
import org.junit.jupiter.api.*;
import org.junit.jupiter.api.condition.EnabledIfSystemProperty;
import org.slf4j.MDC;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.mock.web.MockMultipartFile;
import org.springframework.test.context.bean.override.mockito.MockitoSpyBean;
import org.springframework.test.web.servlet.*;
import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.*;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.*;

@SpringBootTest(properties="app.media-cleanup-enabled=false")
@AutoConfigureMockMvc
@EnabledIfSystemProperty(named="database.tests",matches="true")
class ContentTest {
    @Autowired JdbcTemplate db;@Autowired AuthService auth;@Autowired ContentService content;@Autowired CatalogService catalog;@Autowired MediaService media;@Autowired MediaCleanupService cleanup;@Autowired RichText rich;@Autowired MockMvc mvc;@Autowired ObjectMapper json;
    @MockitoSpyBean BusinessClock clock;@MockitoSpyBean Audit audit;
    String prefix;long adminId;Map<String,Object> session;String cover,body;
    @BeforeEach void setup()throws Exception{
        prefix="ct_"+UUID.randomUUID().toString().substring(0,8);db.update("INSERT INTO admin_user(username,password_hash,display_name,created_at,updated_at) VALUES (?,?,'内容验收夹具',NOW(),NOW())",prefix,auth.hashPassword("FixtureOnly_12345678"));adminId=db.queryForObject("SELECT id FROM admin_user WHERE username=?",Long.class,prefix);session=auth.login(prefix,"FixtureOnly_12345678");
        cover=upload();body=upload();MDC.put("requestId",UUID.randomUUID().toString());
    }
    @AfterEach void finish(){for(String table:List.of("article","activity"))db.update("UPDATE "+table+" SET status='HIDDEN' WHERE title LIKE ?",prefix+"%");db.update("UPDATE scenic_spot SET status='HIDDEN' WHERE name LIKE ?",prefix+"%");db.update("UPDATE scenic_category SET status='DISABLED' WHERE name=?",prefix);db.update("UPDATE admin_user SET status='DISABLED' WHERE id=?",adminId);db.update("UPDATE auth_session SET revoked_at=NOW() WHERE admin_id=?",adminId);MDC.clear();}
    String upload()throws Exception{return media.upload(new MockMultipartFile("file","fixture.png","image/png",Files.readAllBytes(Path.of("../tests/fixtures/media/valid.png"))),"RESOURCE_IMAGE",adminId).get("id").toString();}
    String bearer(){return "Bearer "+session.get("token");}
    Map<String,Object> articleBody(){return new LinkedHashMap<>(Map.of("title",prefix+"联调资讯","category","GUIDE","summary","明确标注的虚拟功能验收内容","coverAssetId",cover,"content","<p>福建旅途测试</p><img data-asset-id=\""+body+"\" src=\"https://untrusted.invalid/expired?signature=old\" onerror=\"alert(1)\"><script>alert(1)</script>"));}
    Map<String,Object> activityBody(){return new LinkedHashMap<>(Map.of("title",prefix+"联调活动","city","福州","location","虚拟活动地点，不用于真实出行","startAt","2026-10-19T10:00:00+08:00","endAt","2026-10-19T12:00:00+08:00","coverAssetId",cover,"content","<p>虚拟活动介绍</p>"));}
    JsonNode call(String method,String path,Object input,int expected)throws Exception{
        var builder=switch(method){case "POST"->post(path);case "PUT"->put(path);case "PATCH"->patch(path);default->get(path);};builder.header("Authorization",bearer());if(input!=null)builder.contentType(MediaType.APPLICATION_JSON).content(json.writeValueAsString(input));
        var response=mvc.perform(builder).andExpect(status().is(expected)).andReturn().getResponse();return json.readTree(response.getContentAsString()).path("data");
    }
    JsonNode statusChange(String type,JsonNode item,String state,int expected)throws Exception{return call("PATCH","/api/v1/admin/"+type+"/"+item.path("id").asText()+"/status",Map.of("version",item.path("version").asInt(),"status",state,"reason","功能验收状态切换"),expected);}
    @Test void articleCrudPublicationAndPermanentMediaWork()throws Exception{
        var article=call("POST","/api/v1/admin/articles",articleBody(),201);String id=article.path("id").asText();assertEquals("DRAFT",article.path("status").asText());
        mvc.perform(get("/api/v1/articles/"+id)).andExpect(status().isNotFound());String stored=db.queryForObject("SELECT content FROM article WHERE id=?",String.class,id);assertTrue(stored.contains("data-asset-id"));assertFalse(stored.contains("src="));assertFalse(stored.contains("onerror"));assertFalse(stored.contains("script"));assertFalse(stored.contains("untrusted"));
        article=statusChange("articles",article,"PUBLISHED",200);var response=mvc.perform(get("/api/v1/articles/"+id)).andExpect(status().isOk()).andExpect(jsonPath("$.data.id").isString()).andExpect(jsonPath("$.data.viewCount").value(0)).andReturn().getResponse();
        var pub=json.readTree(response.getContentAsString()).path("data");assertFalse(pub.has("status"));assertTrue(pub.path("content").asText().contains("PUBLIC_ARTICLE"));String link=media.link(Long.parseLong(body),"PUBLIC_ARTICLE",0,Long.parseLong(id));mvc.perform(get(link)).andExpect(status().isOk());
        var update=articleBody();update.put("version",article.path("version").asInt());update.put("content",article.path("content").asText());article=call("PUT","/api/v1/admin/articles/"+id,update,200);assertFalse(db.queryForObject("SELECT content FROM article WHERE id=?",String.class,id).contains("signature"));
        statusChange("articles",article,"HIDDEN",200);mvc.perform(get(link)).andExpect(status().isNotFound());mvc.perform(get("/api/v1/articles/"+id)).andExpect(status().isNotFound());
    }
    @Test void bodyImageOwnershipPurposeAndExternalSourcesCannotBeBound()throws Exception{
        for(String html:List.of("<img src='https://example.invalid/a.png'>","<img data-asset-id='0'>","<p><script>alert(1)</script></p>")){var input=articleBody();input.put("content",html);call("POST","/api/v1/admin/articles",input,400);}
        db.update("UPDATE file_asset SET purpose='AVATAR' WHERE id=?",body);call("POST","/api/v1/admin/articles",articleBody(),400);db.update("UPDATE file_asset SET purpose='RESOURCE_IMAGE',owner_admin_id=(SELECT MIN(id) FROM admin_user WHERE id<>?) WHERE id=?",adminId,body);call("POST","/api/v1/admin/articles",articleBody(),400);
        assertEquals(0,db.queryForObject("SELECT COUNT(*) FROM article WHERE author_admin_id=?",Integer.class,adminId));assertEquals("TEMP",db.queryForObject("SELECT status FROM file_asset WHERE id=?",String.class,cover));
    }
    @Test void activityCrudAndExactPhaseBoundariesUseBusinessTime()throws Exception{
        var item=call("POST","/api/v1/admin/activities",activityBody(),201);item=statusChange("activities",item,"PUBLISHED",200);String id=item.path("id").asText();
        var start=LocalDateTime.of(2026,10,19,10,0);var end=start.plusHours(2);
        for(var pair:List.of(Map.entry(start.minusNanos(1),"UPCOMING"),Map.entry(start,"ONGOING"),Map.entry(end.minusNanos(1),"ONGOING"),Map.entry(end,"ENDED"))){doReturn(pair.getKey()).when(clock).now();mvc.perform(get("/api/v1/activities/"+id)).andExpect(status().isOk()).andExpect(jsonPath("$.data.phase").value(pair.getValue()));var page=content.list("activities",null,1,50,"","","福州","",pair.getValue());assertTrue(json.valueToTree(page).path("items").toString().contains(id));}
        var input=activityBody();input.put("version",item.path("version").asInt());input.put("location","更新后的虚拟地点");item=call("PUT","/api/v1/admin/activities/"+id,input,200);assertEquals("更新后的虚拟地点",item.path("location").asText());
        statusChange("activities",item,"HIDDEN",200);mvc.perform(get("/api/v1/activities/"+id)).andExpect(status().isNotFound());
    }
    @Test void activityRejectsInvalidDatesAssociationAndUnexpectedFields()throws Exception{
        var input=activityBody();input.put("endAt",input.get("startAt"));call("POST","/api/v1/admin/activities",input,400);input=activityBody();input.put("startAt","2026-10-19T02:00:00Z");call("POST","/api/v1/admin/activities",input,400);input=activityBody();input.put("scenicId","9223372036854775807");call("POST","/api/v1/admin/activities",input,404);input=activityBody();input.put("status","PUBLISHED");call("POST","/api/v1/admin/activities",input,400);
        for(String query:List.of("page=0","size=51","phase=UNKNOWN"))mvc.perform(get("/api/v1/activities?"+query)).andExpect(status().isBadRequest());call("GET","/api/v1/admin/articles?category=OTHER",null,400);
    }
    @Test void staleVersionAndAuditFailurePreserveContentAndAssets()throws Exception{
        var item=call("POST","/api/v1/admin/articles",articleBody(),201);var input=articleBody();input.put("version",item.path("version").asInt());var newer=call("PUT","/api/v1/admin/articles/"+item.path("id").asText(),input,200);call("PUT","/api/v1/admin/articles/"+item.path("id").asText(),input,409);
        String fresh=upload();input.put("version",newer.path("version").asInt());input.put("coverAssetId",fresh);doThrow(new IllegalStateException("injected audit failure")).when(audit).write(anyLong(),eq("ARTICLE_UPDATE"),anyString(),anyString(),any(),any(),any());call("PUT","/api/v1/admin/articles/"+item.path("id").asText(),input,500);assertEquals("TEMP",db.queryForObject("SELECT status FROM file_asset WHERE id=?",String.class,fresh));assertEquals(newer.path("version").asInt(),db.queryForObject("SELECT version FROM article WHERE id=?",Integer.class,item.path("id").asText()));
    }
    @Test void sharedImageContextsAreIndependentAndUnboundOldLinksStopWorking()throws Exception{
        var a=statusChange("articles",call("POST","/api/v1/admin/articles",articleBody(),201),"PUBLISHED",200);var b=statusChange("activities",call("POST","/api/v1/admin/activities",activityBody(),201),"PUBLISHED",200);
        String articleLink=media.link(Long.parseLong(cover),"PUBLIC_ARTICLE",0,a.path("id").asLong());String activityLink=media.link(Long.parseLong(cover),"PUBLIC_ACTIVITY",0,b.path("id").asLong());statusChange("articles",a,"HIDDEN",200);mvc.perform(get(articleLink)).andExpect(status().isNotFound());mvc.perform(get(activityLink)).andExpect(status().isOk());
        var access=media.access(Long.parseLong(cover),null);assertTrue(access.get("url").toString().contains("PUBLIC_ACTIVITY"));
    }
    @Test void listsOnlyPublishPublicContentAndSupportAdminFilters()throws Exception{
        var a=call("POST","/api/v1/admin/articles",articleBody(),201);assertEquals(1L,content.list("articles",adminId,1,10,prefix,"GUIDE","","DRAFT","").get("total"));assertFalse(json.valueToTree(content.list("articles",null,1,50,"","GUIDE","","","")).path("items").toString().contains(prefix));
        a=statusChange("articles",a,"PUBLISHED",200);assertTrue(json.valueToTree(content.list("articles",null,1,50,"","GUIDE","","","")).path("items").toString().contains(prefix));call("GET","/api/v1/admin/articles/"+a.path("id").asText(),null,200);mvc.perform(get("/api/v1/admin/articles")).andExpect(status().isUnauthorized());
    }
    @Test void contentReferencesProtectTemporaryFilesFromCleanupEvenWhenHidden()throws Exception{
        var article=call("POST","/api/v1/admin/articles",articleBody(),201);statusChange("articles",article,"HIDDEN",200);for(String asset:List.of(cover,body)){db.update("UPDATE file_asset SET status='TEMP',created_at=? WHERE id=?",Api.now().minusHours(25),asset);assertFalse(cleanup.cleanOne(Long.parseLong(asset),Api.now().minusHours(24)));}
    }
    @Test void publishedActivityCanLinkToPublishedScenicDetail()throws Exception{
        db.update("INSERT INTO scenic_category(name,sort_order,created_at,updated_at) VALUES (?,0,NOW(),NOW())",prefix);String category=db.queryForObject("SELECT id FROM scenic_category WHERE name=?",Long.class,prefix).toString();
        var spot=catalog.save(null,new CatalogService.SpotWrite(category,prefix+"虚拟关联景点","福州","虚构地址，不用于真实导航",new java.math.BigDecimal("26"),new java.math.BigDecimal("119"),"虚拟关联功能验收","明确标注的功能测试景点","测试开放说明","",cover,List.of(),List.of(),null),adminId);
        spot=catalog.status(spot.get("id").toString(),new CatalogService.StatusWrite(((Number)spot.get("version")).intValue(),"PUBLISHED",null),adminId);
        var input=activityBody();input.put("scenicId",spot.get("id"));var activity=statusChange("activities",call("POST","/api/v1/admin/activities",input,201),"PUBLISHED",200);
        mvc.perform(get("/api/v1/activities/"+activity.path("id").asText())).andExpect(status().isOk()).andExpect(jsonPath("$.data.scenicId").value(spot.get("id").toString()));mvc.perform(get("/api/v1/spots/"+spot.get("id"))).andExpect(status().isOk());
    }
}
