package cn.fujian.tourism.recommendation;

import cn.fujian.tourism.auth.AuthService;
import cn.fujian.tourism.common.Api;
import jakarta.servlet.http.HttpServletRequest;
import org.springframework.web.bind.annotation.*;

@RestController
@RequestMapping("/api/v1/recommendations")
public class RecommendationController {
    private final RecommendationService recommendations;private final AuthService auth;
    public RecommendationController(RecommendationService recommendations,AuthService auth){this.recommendations=recommendations;this.auth=auth;}
    @GetMapping Api list(HttpServletRequest request,@RequestParam(defaultValue="10") int limit){return Api.ok(recommendations.recommend(auth.optionalUser(request),limit));}
}
