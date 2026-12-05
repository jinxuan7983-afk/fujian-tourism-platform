package cn.fujian.tourism.community;

import cn.fujian.tourism.auth.AuthService;
import cn.fujian.tourism.common.Api;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.validation.Valid;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;

/** U25-U39、A51-A57：社区、收藏与管理端审核。 */
@RestController
@RequestMapping("/api/v1")
public class CommunityController {
    private final NoteService notes;private final AuthService auth;
    public CommunityController(NoteService notes,AuthService auth){this.notes=notes;this.auth=auth;}

    @GetMapping("/notes")
    Api list(HttpServletRequest r,@RequestParam(defaultValue="1") int page,@RequestParam(defaultValue="10") int size,@RequestParam(defaultValue="") String scenicId){
        return Api.ok(notes.publicList(notes.viewer(r),page,size,scenicId));
    }
    @GetMapping("/notes/{id}")
    Api detail(@PathVariable String id,HttpServletRequest r){return Api.ok(notes.publicDetail(id,notes.viewer(r)));}
    @GetMapping("/notes/{id}/comments")
    Api comments(@PathVariable String id,@RequestParam(defaultValue="1") int page,@RequestParam(defaultValue="10") int size){
        return Api.ok(notes.comments(id,page,size));
    }
    @PutMapping("/notes/{id}/like")
    Api like(@PathVariable String id,@Valid @RequestBody NoteService.LikeWrite in,HttpServletRequest r){
        return Api.ok(notes.like(id,in.liked(),AuthService.id(auth.user(r))));
    }
    @PostMapping("/notes/{id}/comments")
    ResponseEntity<Api> comment(@PathVariable String id,@Valid @RequestBody NoteService.CommentWrite in,HttpServletRequest r){
        return ResponseEntity.status(201).body(Api.ok(notes.comment(id,in.content(),AuthService.id(auth.user(r)),r.getHeader("Idempotency-Key"))));
    }

    @GetMapping("/me/notes")
    Api mine(HttpServletRequest r,@RequestParam(defaultValue="1") int page,@RequestParam(defaultValue="10") int size,@RequestParam(defaultValue="") String status,@RequestParam(required=false) String creationKey){
        long user=AuthService.id(auth.user(r));
        return Api.ok(creationKey==null?notes.mine(user,page,size,status):notes.draftReceipt(user,creationKey));
    }
    @PostMapping("/me/notes")
    ResponseEntity<Api> create(@Valid @RequestBody NoteService.NoteWrite in,HttpServletRequest r){
        return ResponseEntity.status(201).body(Api.ok(notes.create(in,AuthService.id(auth.user(r)),r.getHeader("Idempotency-Key"))));
    }
    @GetMapping("/me/notes/{id}")
    Api mineDetail(@PathVariable String id,HttpServletRequest r){return Api.ok(notes.mineDetail(id,AuthService.id(auth.user(r))));}
    @PutMapping("/me/notes/{id}")
    Api update(@PathVariable String id,@Valid @RequestBody NoteService.NoteWrite in,HttpServletRequest r){
        return Api.ok(notes.update(id,in,AuthService.id(auth.user(r))));
    }
    @PostMapping("/me/notes/{id}/submit")
    Api submit(@PathVariable String id,@Valid @RequestBody NoteService.SubmitWrite in,HttpServletRequest r){
        return Api.ok(notes.submit(id,in.version(),AuthService.id(auth.user(r))));
    }
    @DeleteMapping("/me/notes/{id}")
    Api delete(@PathVariable String id,@RequestParam int version,HttpServletRequest r){
        return Api.ok(notes.delete(id,version,AuthService.id(auth.user(r))));
    }
    @GetMapping("/me/comments")
    Api myComments(HttpServletRequest r,@RequestParam(defaultValue="1") int page,@RequestParam(defaultValue="10") int size,@RequestParam(defaultValue="") String status,@RequestParam(required=false) String creationKey){
        long user=AuthService.id(auth.user(r));
        return Api.ok(creationKey==null?notes.myComments(user,page,size,status):notes.commentReceipt(user,creationKey));
    }
    @DeleteMapping("/me/comments/{id}")
    Api deleteComment(@PathVariable String id,@RequestParam int version,HttpServletRequest r){
        return Api.ok(notes.deleteComment(id,version,AuthService.id(auth.user(r))));
    }
    @PutMapping("/me/favorites/{spotId}")
    Api favorite(@PathVariable String spotId,@Valid @RequestBody NoteService.FavoriteWrite in,HttpServletRequest r){
        return Api.ok(notes.favorite(spotId,in.favorite(),AuthService.id(auth.user(r))));
    }
    @GetMapping("/me/favorites")
    Api favorites(HttpServletRequest r,@RequestParam(defaultValue="1") int page,@RequestParam(defaultValue="10") int size){
        return Api.ok(notes.favorites(AuthService.id(auth.user(r)),page,size));
    }

    @GetMapping("/admin/notes")
    Api adminList(HttpServletRequest r,@RequestParam(defaultValue="1") int page,@RequestParam(defaultValue="10") int size,@RequestParam(defaultValue="") String status,@RequestParam(defaultValue="") String userId,@RequestParam(defaultValue="") String keyword){
        return Api.ok(notes.adminList(page,size,status,userId,keyword,AuthService.id(auth.admin(r))));
    }
    @GetMapping("/admin/notes/{id}")
    Api adminDetail(@PathVariable String id,HttpServletRequest r){
        return Api.ok(notes.adminDetail(id,AuthService.id(auth.admin(r))));
    }
    @PostMapping("/admin/notes/{id}/review")
    Api review(@PathVariable String id,@Valid @RequestBody NoteService.ReviewWrite in,HttpServletRequest r){
        return Api.ok(notes.review(id,in,AuthService.id(auth.admin(r))));
    }
    @PostMapping("/admin/notes/{id}/hide")
    Api hide(@PathVariable String id,@Valid @RequestBody NoteService.HideWrite in,HttpServletRequest r){
        return Api.ok(notes.hide(id,in,AuthService.id(auth.admin(r))));
    }
    @GetMapping("/admin/comments")
    Api adminComments(HttpServletRequest r,@RequestParam(defaultValue="1") int page,@RequestParam(defaultValue="10") int size,@RequestParam(defaultValue="") String status,@RequestParam(defaultValue="") String noteId,@RequestParam(defaultValue="") String userId){
        return Api.ok(notes.adminComments(page,size,status,noteId,userId,AuthService.id(auth.admin(r))));
    }
    @PostMapping("/admin/comments/{id}/review")
    Api reviewComment(@PathVariable String id,@Valid @RequestBody NoteService.ReviewWrite in,HttpServletRequest r){
        return Api.ok(notes.reviewComment(id,in,AuthService.id(auth.admin(r))));
    }
    @PostMapping("/admin/comments/{id}/hide")
    Api hideComment(@PathVariable String id,@Valid @RequestBody NoteService.HideWrite in,HttpServletRequest r){
        return Api.ok(notes.hideComment(id,in,AuthService.id(auth.admin(r))));
    }
}
