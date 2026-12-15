package cn.fujian.tourism;

import cn.fujian.tourism.auth.*;
import cn.fujian.tourism.common.*;
import cn.fujian.tourism.community.NoteService;
import cn.fujian.tourism.media.MediaService;
import java.nio.file.*;
import java.util.*;
import java.util.concurrent.*;
import org.junit.jupiter.api.*;
import org.junit.jupiter.api.condition.EnabledIfSystemProperty;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.mock.web.MockMultipartFile;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.web.servlet.MockMvc;
import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.*;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.*;

/** M5 T29-T32：游记草稿与提交、审核下架、评论、点赞与收藏。 */
@SpringBootTest(properties="app.media-cleanup-enabled=false")
@AutoConfigureMockMvc
@EnabledIfSystemProperty(named="database.tests",matches="true")
class M5CommunityTest {
    @Autowired JdbcTemplate db;@Autowired NoteService notes;@Autowired WechatUserService users;@Autowired AuthService auth;@Autowired MediaService media;@Autowired MockMvc mvc;
    @MockitoBean WechatGateway gateway;
    String prefix,tokenA,tokenB;long admin,spot,category,userA,userB;

    @BeforeEach void setup()throws Exception{
        prefix="m5_"+UUID.randomUUID().toString().substring(0,8);
        org.slf4j.MDC.put("requestId",prefix);
        when(gateway.exchange(anyString())).thenAnswer(call->prefix+call.getArgument(0));
        db.update("INSERT INTO admin_user(username,password_hash,display_name,created_at,updated_at) VALUES (?,?,'虚拟社区验收',NOW(),NOW())",prefix,auth.hashPassword("FixtureOnly_12345678"));
        admin=db.queryForObject("SELECT id FROM admin_user WHERE username=?",Long.class,prefix);
        category=db.queryForObject("SELECT id FROM scenic_category ORDER BY id LIMIT 1",Long.class);
        long cover=Long.parseLong(media.upload(new MockMultipartFile("file","note-cover.png","image/png",Files.readAllBytes(Path.of("../tests/fixtures/media/valid.png"))),"RESOURCE_IMAGE",admin).get("id").toString());
        db.update("INSERT INTO scenic_spot(category_id,name,city,address,latitude,longitude,summary,description,open_hours,cover_asset_id,gallery_asset_ids,status,created_at,updated_at) VALUES (?,?,?,?,26.07,119.29,?,?,?,?,'[]','PUBLISHED',NOW(),NOW())",category,prefix+"景点","福州","福州市虚拟验收路1号","虚拟社区验收景点","仅用于自动化验收的虚拟景点","以景区公告为准",cover);
        spot=db.queryForObject("SELECT id FROM scenic_spot WHERE name=?",Long.class,prefix+"景点");
        var sa=users.login("a");var sb=users.login("b");
        tokenA=sa.get("token").toString();tokenB=sb.get("token").toString();
        userA=Long.parseLong(((Map<?,?>)sa.get("profile")).get("id").toString());
        userB=Long.parseLong(((Map<?,?>)sb.get("profile")).get("id").toString());
    }
    @AfterEach void finish(){
        for(String table:List.of("note_like","note_comment"))db.update("DELETE FROM "+table+" WHERE user_id IN (SELECT id FROM app_user WHERE openid LIKE ?)",prefix+"%");
        db.update("DELETE ni FROM note_image ni JOIN travel_note n ON n.id=ni.note_id JOIN app_user u ON u.id=n.user_id WHERE u.openid LIKE ?",prefix+"%");
        db.update("DELETE n FROM travel_note n JOIN app_user u ON u.id=n.user_id WHERE u.openid LIKE ?",prefix+"%");
        db.update("DELETE f FROM scenic_favorite f JOIN app_user u ON u.id=f.user_id WHERE u.openid LIKE ?",prefix+"%");
        db.update("DELETE FROM article WHERE author_admin_id=?",admin);
        db.update("DELETE FROM scenic_spot WHERE id=?",spot);
        // 用户头像与文件归属互相引用，先解除头像引用再删除测试账号上传的文件。
        db.update("UPDATE app_user SET avatar_asset_id=NULL WHERE openid LIKE ?",prefix+"%");
        db.update("DELETE FROM file_asset WHERE owner_user_id IN (SELECT id FROM app_user WHERE openid LIKE ?)",prefix+"%");
        db.update("DELETE FROM file_asset WHERE owner_admin_id=?",admin);
        db.update("DELETE FROM auth_session WHERE user_id IN (SELECT id FROM app_user WHERE openid LIKE ?) OR admin_id=?",prefix+"%",admin);
        db.update("DELETE FROM app_user WHERE openid LIKE ?",prefix+"%");
        db.update("DELETE FROM operation_log WHERE admin_id=?",admin);
        db.update("DELETE FROM admin_user WHERE id=?",admin);
        org.slf4j.MDC.remove("requestId");
    }
    private long asset(long user,String name)throws Exception{
        return Long.parseLong(media.upload(new MockMultipartFile("file",name,"image/png",Files.readAllBytes(Path.of("../tests/fixtures/media/valid.png"))),"NOTE_IMAGE","USER",user).get("id").toString());
    }
    private NoteService.NoteWrite write(String title,String content,List<String> images,Integer version){
        return new NoteService.NoteWrite(title,content,null,images,version);
    }
    private Map<String,Object> draft(String title,String content){
        return notes.create(write(title,content,List.of(),null),userA);
    }
    private Map<String,Object> submit(long id,int version){return notes.submit(Long.toString(id),version,userA);}
    private long id(Map<String,Object> note){return Long.parseLong(note.get("id").toString());}
    private int version(Map<String,Object> note){return ((Number)note.get("version")).intValue();}
    private long publish(String title)throws Exception{
        var note=draft(title,"这是用于自动化验收的游记正文，长度超过二十个字符以便提交审核。");
        var submitted=submit(id(note),version(note));
        var approved=notes.review(Long.toString(id(note)),new NoteService.ReviewWrite(version(submitted),"APPROVE",null),admin);
        assertEquals("PUBLISHED",approved.get("status"));return id(note);
    }
    private String noteStatus(long note){return db.queryForObject("SELECT status FROM travel_note WHERE id=?",String.class,note);}

    @Test void parallelKeyedDraftCreatesOneRowAndSeparatesAuthors()throws Exception {
        var key=UUID.randomUUID().toString();
        var input=write("恢复同一篇游记","这是测试游记创建请求重放的正文。",List.of(),null);
        var pool=Executors.newFixedThreadPool(2);
        var start=new CyclicBarrier(2);
        Callable<Long> attempt=()->{start.await(5,TimeUnit.SECONDS);return id(notes.create(input,userA,key));};
        try {
            var first=pool.submit(attempt);
            var second=pool.submit(attempt);
            long created=first.get(15,TimeUnit.SECONDS);
            assertEquals(created,second.get(15,TimeUnit.SECONDS).longValue());
            assertEquals(1,db.queryForObject("SELECT COUNT(*) FROM travel_note WHERE user_id=? AND creation_key=?",Integer.class,userA,key));
            assertNotEquals(created,id(notes.create(input,userB,key)));
            assertEquals("IDEMPOTENCY_CONFLICT",assertThrows(Problem.class,
                ()->notes.create(write("改过的标题",input.content(),List.of(),null),userA,key)).code);
        } finally { pool.shutdownNow(); }
    }

    @Test void keyedCommentCanRetryThroughHttpWithoutDuplicatingTheReviewQueue()throws Exception {
        long note=publish("测试评论重放");
        String url="/api/v1/notes/"+note+"/comments";
        String key=UUID.randomUUID().toString();
        String body="{\"content\":\"确认只有一条待审核评论\"}";
        var first=mvc.perform(post(url).header("Authorization","Bearer "+tokenB).header("Idempotency-Key",key)
                .contentType(MediaType.APPLICATION_JSON).content(body))
            .andExpect(status().isCreated()).andExpect(jsonPath("$.data.status").value("PENDING")).andReturn();
        String response=first.getResponse().getContentAsString();
        String commentId=com.jayway.jsonpath.JsonPath.read(response,"$.data.id");
        mvc.perform(post(url).header("Authorization","Bearer "+tokenB).header("Idempotency-Key",key)
                .contentType(MediaType.APPLICATION_JSON).content(body))
            .andExpect(status().isCreated()).andExpect(jsonPath("$.data.id").value(commentId));
        mvc.perform(post(url).header("Authorization","Bearer "+tokenB).header("Idempotency-Key",key)
                .contentType(MediaType.APPLICATION_JSON).content("{\"content\":\"使用相同请求号提交其他内容\"}"))
            .andExpect(status().isConflict()).andExpect(jsonPath("$.code").value("IDEMPOTENCY_CONFLICT"));
        assertEquals(1,db.queryForObject("SELECT COUNT(*) FROM note_comment WHERE note_id=? AND user_id=?",Integer.class,note,userB));
    }

    @Test void keyedReceiptsArePrivateAndRetainDeletedStatusForRecovery()throws Exception{
        long published=publish("测试评论回执");
        String key=UUID.randomUUID().toString();
        var draft=notes.create(write("恢复草稿","隔离测试的私人草稿正文。",List.of(),null),userA,key);
        var comment=notes.comment(Long.toString(published),"隔离测试的私人待审核评论",userA,key);
        String own="Bearer "+tokenA,other="Bearer "+tokenB;
        for(String list:List.of("notes","comments")){
            var target=list.equals("notes")?draft:comment;
            String route="/api/v1/me/"+list;
            mvc.perform(get(route).param("creationKey",key)).andExpect(status().isUnauthorized());
            mvc.perform(get(route).header("Authorization",other).param("creationKey",key))
                .andExpect(status().isOk()).andExpect(jsonPath("$.data.creationKey").value(key))
                .andExpect(jsonPath("$.data.result").value(org.hamcrest.Matchers.nullValue()));
            mvc.perform(get(route).header("Authorization",own).param("creationKey",key))
                .andExpect(status().isOk()).andExpect(jsonPath("$.data.creationKey").value(key))
                .andExpect(jsonPath("$.data.result.id").value(target.get("id")))
                .andExpect(jsonPath("$.data.result.status").value(target.get("status")))
                .andExpect(jsonPath("$.data.result.content").doesNotExist());
            mvc.perform(delete(route+"/"+target.get("id")).header("Authorization",own).param("version",target.get("version").toString()))
                .andExpect(status().isOk());
            mvc.perform(get(route).header("Authorization",own).param("creationKey",key))
                .andExpect(status().isOk()).andExpect(jsonPath("$.data.result.id").value(target.get("id")))
                .andExpect(jsonPath("$.data.result.status").value("DELETED"));
            mvc.perform(get(route).header("Authorization",own).param("creationKey","invalid"))
                .andExpect(status().isBadRequest()).andExpect(jsonPath("$.code").value("INVALID_ARGUMENT"));
        }
    }

    @Test void publicImageRemovesStoredMetadataWhileOwnerCanStillAccessOriginal()throws Exception{
        byte[] jpeg=Files.readAllBytes(Path.of("../tests/fixtures/media/valid.jpg"));
        byte[] metadata="SYNTHETIC_PRIVATE_METADATA".getBytes(java.nio.charset.StandardCharsets.US_ASCII);
        byte[] stored=java.nio.ByteBuffer.allocate(jpeg.length+4+metadata.length)
            .put(jpeg,0,2).put((byte)0xff).put((byte)0xfe).putShort((short)(metadata.length+2))
            .put(metadata).put(jpeg,2,jpeg.length-2).array();
        var image=media.upload(new MockMultipartFile("file","legacy.jpg","image/jpeg",stored),"NOTE_IMAGE","USER",userA);
        var note=notes.create(write("图片元数据","这是一篇公开游记的图片元数据测试，原文件应保留但公开展示不得泄露。",List.of(image.get("id").toString()),null),userA);
        var pending=submit(id(note),version(note));
        notes.review(note.get("id").toString(),new NoteService.ReviewWrite(version(pending),"APPROVE",null),admin);
        var urls=(List<?>)notes.publicDetail(note.get("id").toString(),null).get("imageUrls");
        byte[] exposed=mvc.perform(get(urls.get(0).toString())).andExpect(status().isOk())
            .andExpect(content().contentType(MediaType.IMAGE_JPEG)).andReturn().getResponse().getContentAsByteArray();
        assertFalse(new String(exposed,java.nio.charset.StandardCharsets.ISO_8859_1).contains("SYNTHETIC_PRIVATE_METADATA"));
        mvc.perform(get(image.get("previewUrl").toString())).andExpect(status().isOk()).andExpect(content().bytes(stored));
    }

    @Test void draftAllowsEmptyButSubmitEnforcesTitleAndContent(){
        var note=draft(null,null);
        assertEquals("DRAFT",note.get("status"));assertEquals("",note.get("title"));assertEquals("",note.get("content"));
        assertEquals(400,assertThrows(Problem.class,()->submit(id(note),version(note))).status);
        var shortNote=notes.update(Long.toString(id(note)),write("太短","只有十个字左右的正文",List.of(),version(note)),userA);
        assertEquals(400,assertThrows(Problem.class,()->submit(id(note),version(shortNote))).status);
        var complete=notes.update(Long.toString(id(note)),write("闽地游记","这是用于自动化验收的游记正文，长度超过二十个字符以便提交审核。",List.of(),version(shortNote)),userA);
        var pending=submit(id(note),version(complete));
        assertEquals("PENDING",pending.get("status"));assertNotNull(pending.get("imageAssetIds"));
        assertEquals(404,assertThrows(Problem.class,()->notes.publicDetail(Long.toString(id(note)),null)).status);
        assertEquals(1,db.queryForObject("SELECT COUNT(*) FROM travel_note WHERE id=? AND status='PENDING'",Integer.class,id(note)));
    }

    @Test void imagesMustBelongToAuthorAndOnlyAuthorCanOperate()throws Exception{
        long mine=asset(userA,"mine.png"),other=asset(userB,"other.png");
        assertEquals(400,assertThrows(Problem.class,()->notes.create(write("他人图片","这是用于自动化验收的游记正文，长度超过二十个字符。",List.of(Long.toString(other)),null),userA)).status);
        var note=notes.create(write("我的图片","这是用于自动化验收的游记正文，长度超过二十个字符。",List.of(Long.toString(mine)),null),userA);
        assertEquals(List.of(Long.toString(mine)),note.get("imageAssetIds"));
        assertEquals("ACTIVE",db.queryForObject("SELECT status FROM file_asset WHERE id=?",String.class,mine));
        assertEquals(404,assertThrows(Problem.class,()->notes.mineDetail(Long.toString(id(note)),userB)).status);
        assertEquals(404,assertThrows(Problem.class,()->notes.update(Long.toString(id(note)),write("越权","这是用于自动化验收的游记正文，长度超过二十个字符。",List.of(),version(note)),userB)).status);
        assertEquals(404,assertThrows(Problem.class,()->notes.submit(Long.toString(id(note)),version(note),userB)).status);
        assertEquals(404,assertThrows(Problem.class,()->notes.delete(Long.toString(id(note)),version(note),userB)).status);
        assertEquals("DRAFT",noteStatus(id(note)));
    }

    @Test void reviewVersionConflictDoesNotPublishNewerDraft()throws Exception{
        var note=draft("版本竞争","这是用于自动化验收的游记正文，长度超过二十个字符以便提交审核。");
        var submitted=submit(id(note),version(note));
        int reviewedVersion=version(submitted);
        var edited=notes.update(Long.toString(id(note)),write("版本竞争","作者在审核期间保存的新草稿正文，长度超过二十个字符。",List.of(),reviewedVersion),userA);
        assertEquals("DRAFT",edited.get("status"));
        var conflict=assertThrows(Problem.class,()->notes.review(Long.toString(id(note)),new NoteService.ReviewWrite(reviewedVersion,"APPROVE",null),admin));
        assertEquals("VERSION_CONFLICT",conflict.code);
        assertEquals("DRAFT",noteStatus(id(note)));
        assertEquals(404,assertThrows(Problem.class,()->notes.publicDetail(Long.toString(id(note)),null)).status);
        var resubmitted=submit(id(note),version(edited));
        var approved=notes.review(Long.toString(id(note)),new NoteService.ReviewWrite(version(resubmitted),"APPROVE",null),admin);
        assertEquals("PUBLISHED",approved.get("status"));assertNotNull(approved.get("publishedAt"));
        assertEquals("版本竞争",notes.publicDetail(Long.toString(id(note)),null).get("title"));
    }

    @Test void messagesIncludeOnlyOwnersLatestModerationResult()throws Exception{
        long id=publish("仅对作者可见的审核消息");
        String path="/api/v1/me/messages";
        mvc.perform(get(path).header("Authorization","Bearer "+tokenA))
            .andExpect(status().isOk()).andExpect(jsonPath("$.data.items[0].target").value(Long.toString(id)))
            .andExpect(jsonPath("$.data.items[0].action").value("PUBLISHED"));
        // 上一次 HTTP 请求结束时会清理 MDC。接下来的直接服务调用模拟独立的下架请求。
        org.slf4j.MDC.put("requestId",prefix+"-hide");
        notes.hide(Long.toString(id),new NoteService.HideWrite(db.queryForObject("SELECT version FROM travel_note WHERE id=?",Integer.class,id),"隐藏原因"),admin);
        mvc.perform(get(path).header("Authorization","Bearer "+tokenA))
            .andExpect(status().isOk()).andExpect(jsonPath("$.data.total").value(1))
            .andExpect(jsonPath("$.data.items[0].action").value("HIDDEN"))
            .andExpect(jsonPath("$.data.items[0].reason").doesNotExist());
        mvc.perform(get(path).header("Authorization","Bearer "+tokenB))
            .andExpect(status().isOk()).andExpect(jsonPath("$.data.total").value(0));
    }

    @Test void onlyPublishedGuidesThatMentionThePublicSpotAreLinked()throws Exception{
        for(String category:List.of("GUIDE","NEWS")){
            db.update("""
                INSERT INTO article(title,category,summary,cover_asset_id,content,body_asset_ids,author_admin_id,status,published_at,created_at,updated_at)
                SELECT ?,?,name,cover_asset_id,'正文','[]',?,'PUBLISHED',NOW(),NOW(),NOW() FROM scenic_spot WHERE id=?
                """,prefix+"攻略",category,admin,spot);
        }
        String url="/api/v1/articles?category=GUIDE&scenicId="+spot;
        mvc.perform(get(url)).andExpect(status().isOk()).andExpect(jsonPath("$.data.total").value(1))
            .andExpect(jsonPath("$.data.items[0].title").value(prefix+"攻略"));
        mvc.perform(get("/api/v1/articles?category=NEWS&scenicId="+spot)).andExpect(status().isBadRequest());
        db.update("UPDATE scenic_spot SET status='HIDDEN' WHERE id=?",spot);
        mvc.perform(get(url)).andExpect(status().isOk()).andExpect(jsonPath("$.data.total").value(0));
    }

    @Test void hiddenAuthorMaySaveDraftAndResubmitButOnlyFreshReviewPublishes()throws Exception{
        long note=publish("下架处置");
        var hidden=notes.hide(Long.toString(note),new NoteService.HideWrite(db.queryForObject("SELECT version FROM travel_note WHERE id=?",Integer.class,note),"内容不符合社区规范"),admin);
        assertEquals("HIDDEN",hidden.get("status"));
        assertEquals(404,assertThrows(Problem.class,()->notes.publicDetail(Long.toString(note),null)).status);
        assertEquals("内容不符合社区规范",notes.mineDetail(Long.toString(note),userA).get("reviewReason"));
        assertEquals("STATE_CONFLICT",assertThrows(Problem.class,()->submit(note,version(hidden))).code);
        var edited=notes.update(Long.toString(note),write("修改下架稿","作者已修改下架内容，重新提交时必须经过管理员审核才能公开。",List.of(),version(hidden)),userA);
        assertEquals("DRAFT",edited.get("status"));assertEquals(version(hidden)+1,version(edited));
        assertEquals(404,assertThrows(Problem.class,()->notes.publicDetail(Long.toString(note),null)).status);
        assertEquals(404,assertThrows(Problem.class,()->notes.comments(Long.toString(note),1,10)).status);
        var pending=submit(note,version(edited));assertEquals("PENDING",pending.get("status"));
        assertEquals(404,assertThrows(Problem.class,()->notes.publicDetail(Long.toString(note),null)).status);
        assertEquals("VERSION_CONFLICT",assertThrows(Problem.class,()->notes.review(Long.toString(note),new NoteService.ReviewWrite(version(hidden),"APPROVE",null),admin)).code);
        var approved=notes.review(Long.toString(note),new NoteService.ReviewWrite(version(pending),"APPROVE",null),admin);
        assertEquals("PUBLISHED",approved.get("status"));assertEquals("修改下架稿",notes.publicDetail(Long.toString(note),null).get("title"));
        assertEquals(1,db.queryForObject("SELECT COUNT(*) FROM operation_log WHERE admin_id=? AND action='NOTE_HIDE' AND target_id=?",Integer.class,admin,Long.toString(note)));
    }

    @Test void hiddenEditStillChecksAuthorVersionAndRollsBackInvalidImages()throws Exception{
        long mine=asset(userA,"hidden-mine.png"),other=asset(userB,"hidden-other.png");
        var draft=notes.create(write("原下架稿","这是一段原游记内容，修改草稿必须遵守版本和图片归属规则。",List.of(Long.toString(mine)),null),userA);
        var pending=submit(id(draft),version(draft));var approved=notes.review(draft.get("id").toString(),new NoteService.ReviewWrite(version(pending),"APPROVE",null),admin);
        var hidden=notes.hide(draft.get("id").toString(),new NoteService.HideWrite(version(approved),"需要修改"),admin);
        assertEquals(404,assertThrows(Problem.class,()->notes.update(draft.get("id").toString(),write("越权","足够长的正文用于检验其他账号不能修改作者已下架的游记内容。",List.of(),version(hidden)),userB)).status);
        assertEquals("VERSION_CONFLICT",assertThrows(Problem.class,()->notes.update(draft.get("id").toString(),write("旧版本","足够长的正文用于检验过期版本不能修改作者已下架的游记内容。",List.of(),version(hidden)-1),userA)).code);
        assertEquals(400,assertThrows(Problem.class,()->notes.update(draft.get("id").toString(),write("不应写入","非法图片校验失败时，标题正文状态与全部图片引用必须保持原样。",List.of(Long.toString(other)),version(hidden)),userA)).status);
        var unchanged=notes.mineDetail(draft.get("id").toString(),userA);assertEquals("HIDDEN",unchanged.get("status"));assertEquals(version(hidden),version(unchanged));assertEquals("原下架稿",unchanged.get("title"));assertEquals(List.of(Long.toString(mine)),unchanged.get("imageAssetIds"));
        assertEquals("ACTIVE",db.queryForObject("SELECT status FROM file_asset WHERE id=?",String.class,mine));
        var edited=notes.update(draft.get("id").toString(),write("合规新草稿","作者改正后保存草稿，但保存本身不意味着已经审核通过或重新公开。",List.of(Long.toString(mine)),version(hidden)),userA);
        assertEquals("DRAFT",edited.get("status"));assertEquals(version(hidden)+1,version(edited));assertEquals(404,assertThrows(Problem.class,()->notes.publicDetail(draft.get("id").toString(),null)).status);
    }

    @Test void deleteAfterHiddenDraftUsesFreshVersionAndRemainsTerminal()throws Exception{
        long note=publish("删除终态");var hidden=notes.hide(Long.toString(note),new NoteService.HideWrite(db.queryForObject("SELECT version FROM travel_note WHERE id=?",Integer.class,note),"下架后重新编辑"),admin);
        var edited=notes.update(Long.toString(note),write("重新编辑后删除","作者重新编辑后的内容仍可以删除，但已删除游记必须保持终态。",List.of(),version(hidden)),userA);
        assertEquals("VERSION_CONFLICT",assertThrows(Problem.class,()->notes.delete(Long.toString(note),version(hidden),userA)).code);
        var deleted=notes.delete(Long.toString(note),version(edited),userA);
        assertEquals(true,deleted.get("deleted"));
        assertEquals("DELETED",noteStatus(note));
        int deletedVersion=version(edited)+1;
        var again=assertThrows(Problem.class,()->notes.delete(Long.toString(note),deletedVersion,userA));
        assertEquals("STATE_CONFLICT",again.code);
        assertEquals(404,assertThrows(Problem.class,()->notes.mineDetail(Long.toString(note),userA)).status);
        assertEquals("STATE_CONFLICT",assertThrows(Problem.class,()->notes.update(Long.toString(note),write("不能复活","已删除游记不能再次编辑为草稿，也不能通过旧页面重新提交审核。",List.of(),deletedVersion),userA)).code);
        assertEquals("STATE_CONFLICT",assertThrows(Problem.class,()->submit(note,deletedVersion)).code);
        assertEquals(0,db.queryForObject("SELECT COUNT(*) FROM travel_note WHERE id=? AND status<>'DELETED'",Integer.class,note));
    }

    @Test void commentsArePendingUntilApprovedAndFollowParentVisibility()throws Exception{
        long note=publish("评论审核");
        var comment=notes.comment(Long.toString(note),"这是一条等待审核的评论",userB);
        assertEquals("PENDING",comment.get("status"));
        assertEquals(0,((Number)notes.comments(Long.toString(note),1,10).get("total")).intValue());
        var mine=notes.myComments(userB,1,10,"");
        assertEquals(1,((Number)mine.get("total")).intValue());
        assertEquals("PENDING",((List<Map<String,Object>>)mine.get("items")).get(0).get("status"));
        var approved=notes.reviewComment(comment.get("id").toString(),new NoteService.ReviewWrite(((Number)comment.get("version")).intValue(),"APPROVE",null),admin);
        assertEquals("PUBLISHED",approved.get("status"));
        assertEquals(1,((Number)notes.comments(Long.toString(note),1,10).get("total")).intValue());
        var second=notes.comment(Long.toString(note),"父游记隐藏后待审的评论",userB);
        notes.hide(Long.toString(note),new NoteService.HideWrite(db.queryForObject("SELECT version FROM travel_note WHERE id=?",Integer.class,note),"父项下架"),admin);
        assertEquals(404,assertThrows(Problem.class,()->notes.comments(Long.toString(note),1,10)).status);
        var blocked=assertThrows(Problem.class,()->notes.reviewComment(second.get("id").toString(),new NoteService.ReviewWrite(((Number)second.get("version")).intValue(),"APPROVE",null),admin));
        assertEquals("STATE_CONFLICT",blocked.code);
        notes.deleteComment(comment.get("id").toString(),((Number)approved.get("version")).intValue(),userB);
        assertEquals("DELETED",db.queryForObject("SELECT status FROM note_comment WHERE id=?",String.class,Long.parseLong(comment.get("id").toString())));
    }

    @Test void likeUsesExplicitTargetStateAndHiddenNoteOnlyAllowsCleanup()throws Exception{
        long note=publish("点赞幂等");
        var first=notes.like(Long.toString(note),true,userB);assertEquals(1L,first.get("likeCount"));
        var repeat=notes.like(Long.toString(note),true,userB);assertEquals(1L,repeat.get("likeCount"));
        assertEquals(1,db.queryForObject("SELECT COUNT(*) FROM note_like WHERE note_id=?",Integer.class,note));
        assertEquals(true,notes.publicDetail(Long.toString(note),userB).get("liked"));
        notes.hide(Long.toString(note),new NoteService.HideWrite(db.queryForObject("SELECT version FROM travel_note WHERE id=?",Integer.class,note),"点赞目标下架"),admin);
        assertEquals(404,assertThrows(Problem.class,()->notes.like(Long.toString(note),true,userA)).status);
        var cleaned=notes.like(Long.toString(note),false,userB);assertEquals(0L,cleaned.get("likeCount"));
        notes.like(Long.toString(note),false,userB);
        assertEquals(0,db.queryForObject("SELECT COUNT(*) FROM note_like WHERE note_id=?",Integer.class,note));
    }

    @Test void favoritesAreIdempotentAndKeepHiddenSpotVisibleAsUnavailable()throws Exception{
        var added=notes.favorite(Long.toString(spot),true,userA);assertEquals(true,added.get("favorite"));
        notes.favorite(Long.toString(spot),true,userA);
        assertEquals(1,db.queryForObject("SELECT COUNT(*) FROM scenic_favorite WHERE scenic_id=?",Integer.class,spot));
        var list=notes.favorites(userA,1,10);
        assertEquals(1,((Number)list.get("total")).intValue());
        var card=((List<Map<String,Object>>)list.get("items")).get(0);
        assertEquals(true,card.get("available"));
        db.update("UPDATE scenic_spot SET status='HIDDEN' WHERE id=?",spot);
        assertEquals(404,assertThrows(Problem.class,()->notes.favorite(Long.toString(spot),true,userB)).status);
        var afterHide=((List<Map<String,Object>>)notes.favorites(userA,1,10).get("items")).get(0);
        assertEquals(false,afterHide.get("available"));assertNull(afterHide.get("coverUrl"));
        notes.favorite(Long.toString(spot),false,userA);
        assertEquals(0,((Number)notes.favorites(userA,1,10).get("total")).intValue());
        db.update("UPDATE scenic_spot SET status='PUBLISHED' WHERE id=?",spot);
    }

    @Test void adminQueueFiltersAndDetailExposeVersionAndSubmittedAt()throws Exception{
        long cover=asset(userA,"review-list-cover.png");
        var note=notes.create(write("后台队列","这是用于自动化验收的游记正文，长度超过二十个字符以便提交审核。",List.of(Long.toString(cover)),null),userA);
        var submitted=submit(id(note),version(note));
        var queue=notes.adminList(1,10,"PENDING",Long.toString(userA),"",admin);
        assertEquals(1,((Number)queue.get("total")).intValue());
        var row=(Map<?,?>)((List<?>)queue.get("items")).get(0);
        var detail=notes.adminDetail(Long.toString(id(note)),admin);
        assertEquals("PENDING",detail.get("status"));assertNotNull(detail.get("submittedAt"));assertNotNull(detail.get("version"));
        assertEquals(version(submitted),((Number)detail.get("version")).intValue());
        var missingReason=assertThrows(Problem.class,()->notes.review(Long.toString(id(note)),new NoteService.ReviewWrite(version(submitted),"REJECT",null),admin));
        assertEquals(400,missingReason.status);
        var rejected=notes.review(Long.toString(id(note)),new NoteService.ReviewWrite(version(submitted),"REJECT","缺少景点实拍说明"),admin);
        assertEquals("REJECTED",rejected.get("status"));assertEquals("缺少景点实拍说明",rejected.get("reviewReason"));
        mvc.perform(get((String)row.get("coverUrl"))).andExpect(status().isOk()).andExpect(content().contentType("image/png"));
    }

    @Test void httpContractRejectsMissingVersionUnknownFieldsAndAdminToken()throws Exception{
        long note=publish("契约检查");
        mvc.perform(delete("/api/v1/me/notes/"+note).header("Authorization","Bearer "+tokenA)).andExpect(status().isBadRequest());
        mvc.perform(put("/api/v1/notes/"+note+"/like").header("Authorization","Bearer "+tokenA).contentType(MediaType.APPLICATION_JSON).content("{\"liked\":\"yes\"}")).andExpect(status().isBadRequest());
        mvc.perform(post("/api/v1/me/notes").header("Authorization","Bearer "+tokenA).contentType(MediaType.APPLICATION_JSON).content("{\"title\":\"x\",\"content\":\"y\",\"imageAssetIds\":[],\"unknown\":1}")).andExpect(status().isBadRequest());
        mvc.perform(get("/api/v1/notes/"+note).header("Authorization","Bearer "+adminToken())).andExpect(status().isForbidden());
        mvc.perform(get("/api/v1/notes/"+note)).andExpect(status().isOk()).andExpect(jsonPath("$.data.title").value("契约检查"));
        mvc.perform(get("/api/v1/notes/"+note+"/comments").param("page","0")).andExpect(status().isBadRequest());
    }
    private String adminToken() throws Exception{
        var token=mvc.perform(post("/api/v1/admin/auth/login").contentType(MediaType.APPLICATION_JSON).content("{\"username\":\""+prefix+"\",\"password\":\"FixtureOnly_12345678\"}"));
        try {
            String body=token.andReturn().getResponse().getContentAsString();
            int index=body.indexOf("\"token\":\"");
            return body.substring(index+9,body.indexOf('"',index+9));
        } catch(Exception e){throw new IllegalStateException(e);}
    }
}
