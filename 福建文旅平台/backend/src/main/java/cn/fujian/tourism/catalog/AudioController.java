package cn.fujian.tourism.catalog;

import cn.fujian.tourism.auth.AuthService;
import cn.fujian.tourism.common.Api;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.validation.Valid;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;

@RestController
@RequestMapping("/api/v1")
public class AudioController {
    private final AudioService audios;private final AuthService auth;
    public AudioController(AudioService audios,AuthService auth){this.audios=audios;this.auth=auth;}
    @GetMapping("/spots/{id}/audios") Api published(@PathVariable String id){return Api.ok(audios.published(CatalogService.id(id)));}
    @GetMapping("/admin/spots/{id}/audios") Api list(@PathVariable String id,HttpServletRequest r,@RequestParam(defaultValue="1") int page,@RequestParam(defaultValue="10") int size,@RequestParam(defaultValue="") String status){auth.admin(r);return Api.ok(audios.list(CatalogService.id(id),page,size,status));}
    @PostMapping("/admin/spots/{id}/audios") ResponseEntity<Api> create(@PathVariable String id,@RequestBody @Valid AudioService.AudioWrite in,HttpServletRequest r){return ResponseEntity.status(201).body(Api.ok(audios.create(CatalogService.id(id),in,AuthService.id(auth.admin(r)))));}
    @PutMapping("/admin/audios/{id}") Api update(@PathVariable String id,@RequestBody @Valid AudioService.AudioWrite in,HttpServletRequest r){return Api.ok(audios.update(CatalogService.id(id),in,AuthService.id(auth.admin(r))));}
}
