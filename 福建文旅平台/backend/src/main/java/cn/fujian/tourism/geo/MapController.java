package cn.fujian.tourism.geo;

import cn.fujian.tourism.auth.AuthService;
import cn.fujian.tourism.common.Api;
import jakarta.servlet.http.HttpServletRequest;
import java.math.BigDecimal;
import org.springframework.web.bind.annotation.*;

@RestController
@RequestMapping("/api/v1")
public class MapController {
    private final MapService maps;private final AuthService auth;
    public MapController(MapService maps,AuthService auth){this.maps=maps;this.auth=auth;}
    @GetMapping("/map/spots") Api spots(HttpServletRequest r,@RequestParam(required=false) Double south,@RequestParam(required=false) Double north,@RequestParam(required=false) Double west,@RequestParam(required=false) Double east,@RequestParam(required=false) String city){auth.validateOptional(r);return Api.ok(maps.spots(south,north,west,east,city==null?"":city));}

    @GetMapping("/map/places") Api places(HttpServletRequest request,@RequestParam String keyword,
        @RequestParam(defaultValue="") String city) {
        auth.validateOptional(request);
        return Api.ok(maps.places(keyword,city));
    }

    @GetMapping("/routes") Api route(HttpServletRequest request,@RequestParam BigDecimal fromLatitude,
        @RequestParam BigDecimal fromLongitude,@RequestParam(required=false) String toSpotId,
        @RequestParam(required=false) BigDecimal toLatitude,@RequestParam(required=false) BigDecimal toLongitude,
        @RequestParam(defaultValue="WALKING") String mode) {
        auth.validateOptional(request);
        return Api.ok(maps.route(fromLatitude,fromLongitude,toSpotId,toLatitude,toLongitude,mode));
    }
}
