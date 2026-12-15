package cn.fujian.tourism.content;

import cn.fujian.tourism.auth.AuthService;
import cn.fujian.tourism.catalog.CatalogService;
import cn.fujian.tourism.common.Api;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.validation.Valid;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;

@RestController
@RequestMapping("/api/v1")
public class ContentController {
    private final ContentService content;private final AuthService auth;
    public ContentController(ContentService content,AuthService auth){this.content=content;this.auth=auth;}
    @GetMapping("/{type:articles|activities}") Api list(@PathVariable String type,HttpServletRequest r,@RequestParam(defaultValue="1") int page,@RequestParam(defaultValue="10") int size,@RequestParam(defaultValue="") String category,@RequestParam(defaultValue="") String city,@RequestParam(defaultValue="") String phase,@RequestParam(defaultValue="") String scenicId){auth.validateOptional(r);return Api.ok(content.list(type,null,page,size,"",category,city,"",phase,scenicId));}
    @GetMapping("/{type:articles|activities}/{id}") Api detail(@PathVariable String type,@PathVariable String id,HttpServletRequest r){auth.validateOptional(r);return Api.ok(content.detail(type,id,null));}
    @GetMapping("/admin/{type:articles|activities}") Api adminList(@PathVariable String type,HttpServletRequest r,@RequestParam(defaultValue="1") int page,@RequestParam(defaultValue="10") int size,@RequestParam(defaultValue="") String keyword,@RequestParam(defaultValue="") String category,@RequestParam(defaultValue="") String city,@RequestParam(defaultValue="") String status){return Api.ok(content.list(type,AuthService.id(auth.admin(r)),page,size,keyword,category,city,status,""));}
    @GetMapping("/admin/{type:articles|activities}/{id}") Api adminDetail(@PathVariable String type,@PathVariable String id,HttpServletRequest r){return Api.ok(content.detail(type,id,AuthService.id(auth.admin(r))));}
    @PostMapping("/admin/articles") ResponseEntity<Api> createArticle(@Valid @RequestBody ContentService.ArticleWrite in,HttpServletRequest r){return ResponseEntity.status(201).body(Api.ok(content.saveArticle(null,in,AuthService.id(auth.admin(r)))));}
    @PutMapping("/admin/articles/{id}") Api updateArticle(@PathVariable String id,@Valid @RequestBody ContentService.ArticleWrite in,HttpServletRequest r){return Api.ok(content.saveArticle(id,in,AuthService.id(auth.admin(r))));}
    @PostMapping("/admin/activities") ResponseEntity<Api> createActivity(@Valid @RequestBody ContentService.ActivityWrite in,HttpServletRequest r){return ResponseEntity.status(201).body(Api.ok(content.saveActivity(null,in,AuthService.id(auth.admin(r)))));}
    @PutMapping("/admin/activities/{id}") Api updateActivity(@PathVariable String id,@Valid @RequestBody ContentService.ActivityWrite in,HttpServletRequest r){return Api.ok(content.saveActivity(id,in,AuthService.id(auth.admin(r))));}
    @PatchMapping("/admin/{type:articles|activities}/{id}/status") Api status(@PathVariable String type,@PathVariable String id,@Valid @RequestBody CatalogService.StatusWrite in,HttpServletRequest r){return Api.ok(content.status(type,id,in,AuthService.id(auth.admin(r))));}
}
