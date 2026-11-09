package cn.fujian.tourism.media;

import cn.fujian.tourism.auth.AuthService;
import cn.fujian.tourism.catalog.CatalogService;
import cn.fujian.tourism.common.Api;
import jakarta.servlet.http.HttpServletRequest;
import java.io.IOException;
import org.springframework.core.io.Resource;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.multipart.MultipartFile;

@RestController
@RequestMapping("/api/v1")
public class MediaController {
    private final MediaService media;private final AuthService auth;
    public MediaController(MediaService media,AuthService auth){this.media=media;this.auth=auth;}
    @PostMapping("/assets") ResponseEntity<Api> upload(@RequestPart MultipartFile file,@RequestParam String purpose,HttpServletRequest r) throws IOException {var identity=auth.identity(r);return ResponseEntity.status(201).body(Api.ok(media.upload(file,purpose,identity.type(),identity.id())));}
    @GetMapping("/assets/{id}/access") Api access(@PathVariable String id,HttpServletRequest r){var identity=r.getHeader("Authorization")==null?null:auth.identity(r);return Api.ok(media.access(CatalogService.id(id),identity==null?null:identity.type(),identity==null?null:identity.id()));}
    @GetMapping("/media/{id}") ResponseEntity<Resource> read(@PathVariable String id,@RequestParam String scope,@RequestParam long subject,@RequestParam long ref,@RequestParam long exp,@RequestParam String signature,@RequestHeader(value="Range",required=false) String range)throws IOException{return media.read(CatalogService.id(id),scope,subject,ref,exp,signature,range);}
}
