package cn.fujian.tourism.catalog;

import cn.fujian.tourism.auth.AuthService;
import cn.fujian.tourism.common.Api;
import cn.fujian.tourism.community.NoteService;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.validation.Valid;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;

@RestController
@RequestMapping("/api/v1")
public class CatalogController {
    private final CatalogService catalog;private final AuthService auth;private final NoteService notes;
    public CatalogController(CatalogService catalog,AuthService auth,NoteService notes){this.catalog=catalog;this.auth=auth;this.notes=notes;}
    @GetMapping("/spots") Api spots(HttpServletRequest r,@RequestParam(defaultValue="1") int page,@RequestParam(defaultValue="10") int size,@RequestParam(defaultValue="") String keyword,@RequestParam(defaultValue="") String city,@RequestParam(defaultValue="") String categoryId,@RequestParam(defaultValue="HOT") String sort){auth.validateOptional(r);return Api.ok(catalog.list(null,page,size,keyword,city,categoryId,"",sort));}
    @GetMapping("/spots/{id}") Api spot(@PathVariable String id,HttpServletRequest r){
        Long user=auth.optionalUser(r);var detail=catalog.detail(id,null);
        if(user!=null)detail.put("favorite",notes.favoriteState(user,id));
        return Api.ok(detail);
    }
    @GetMapping("/categories") Api categories(HttpServletRequest r){auth.validateOptional(r);return Api.ok(catalog.taxonomy("categories",false,1,50,"",""));}
    @GetMapping("/admin/spots") Api adminSpots(HttpServletRequest r,@RequestParam(defaultValue="1") int page,@RequestParam(defaultValue="10") int size,@RequestParam(defaultValue="") String keyword,@RequestParam(defaultValue="") String city,@RequestParam(defaultValue="") String categoryId,@RequestParam(defaultValue="") String status,@RequestParam(required=false) String creationKey){return Api.ok(catalog.list(AuthService.id(auth.admin(r)),page,size,keyword,city,categoryId,status,"HOT",creationKey));}
    @GetMapping("/admin/spots/{id}") Api adminSpot(@PathVariable String id,HttpServletRequest r){return Api.ok(catalog.detail(id,AuthService.id(auth.admin(r))));}
    @PostMapping("/admin/spots") ResponseEntity<Api> create(@Valid @RequestBody CatalogService.SpotWrite in,HttpServletRequest r,@RequestHeader(value="Idempotency-Key",required=false) String creationKey){return ResponseEntity.status(201).body(Api.ok(catalog.create(in,AuthService.id(auth.admin(r)),creationKey)));}
    @PutMapping("/admin/spots/{id}") Api update(@PathVariable String id,@Valid @RequestBody CatalogService.SpotWrite in,HttpServletRequest r){return Api.ok(catalog.save(id,in,AuthService.id(auth.admin(r))));}
    @PatchMapping("/admin/spots/{id}/status") Api status(@PathVariable String id,@Valid @RequestBody CatalogService.StatusWrite in,HttpServletRequest r){return Api.ok(catalog.status(id,in,AuthService.id(auth.admin(r))));}
    @GetMapping("/admin/{type:categories|tags}") Api taxonomy(@PathVariable String type,HttpServletRequest r,@RequestParam(defaultValue="1") int page,@RequestParam(defaultValue="50") int size,@RequestParam(defaultValue="") String keyword,@RequestParam(defaultValue="") String status){auth.admin(r);return Api.ok(catalog.taxonomy(type,true,page,size,keyword,status));}
    @PostMapping("/admin/{type:categories|tags}") ResponseEntity<Api> createTaxonomy(@PathVariable String type,@Valid @RequestBody CatalogService.TaxonomyWrite in,HttpServletRequest r){return ResponseEntity.status(201).body(Api.ok(catalog.saveTaxonomy(type,null,in,AuthService.id(auth.admin(r)))));}
    @PutMapping("/admin/{type:categories|tags}/{id}") Api updateTaxonomy(@PathVariable String type,@PathVariable String id,@Valid @RequestBody CatalogService.TaxonomyWrite in,HttpServletRequest r){return Api.ok(catalog.saveTaxonomy(type,id,in,AuthService.id(auth.admin(r))));}
}
