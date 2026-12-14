package cn.fujian.tourism;

import cn.fujian.tourism.auth.AuthService;
import cn.fujian.tourism.common.Errors;
import cn.fujian.tourism.geo.MapController;
import cn.fujian.tourism.geo.MapService;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.sun.net.httpserver.HttpServer;
import java.net.InetSocketAddress;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;
import static org.hamcrest.Matchers.containsString;
import static org.hamcrest.Matchers.hasSize;
import static org.hamcrest.Matchers.not;
import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.*;

class MapPlaceTest {
    private static final String KEY = "map-test-key";
    private static final String ROUTES = "/api/v1/routes";
    private static final String PLACES = "/api/v1/map/places";
    private static final String SUGGESTION = "/ws/place/v1/suggestion/";
    private static final String DIRECTION = "/ws/direction/v1/driving/";
    private final ObjectMapper json = new ObjectMapper();
    private final JdbcTemplate db = mock(JdbcTemplate.class);
    private HttpServer provider;
    private MockMvc mvc;
    private volatile URI upstreamRequest;
    private volatile String upstreamReply;

    @BeforeEach void setup() throws Exception {
        provider = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        provider.createContext("/ws/", exchange -> {
            upstreamRequest = exchange.getRequestURI();
            byte[] body = upstreamReply.getBytes(StandardCharsets.UTF_8);
            exchange.sendResponseHeaders(200, body.length);
            try (var response = exchange.getResponseBody()) { response.write(body); }
        });
        provider.start();
        String base = "http://127.0.0.1:" + provider.getAddress().getPort();
        mvc = MockMvcBuilders.standaloneSetup(new MapController(
                new MapService(db, json, KEY, base, 2000, false, base, 2000), mock(AuthService.class)))
            .setControllerAdvice(new Errors()).build();
    }

    @AfterEach void stopProvider() { if (provider != null) provider.stop(0); }

    @Test void searchesSelectedCityAndReturnsOnlyValidDistinctLocations() throws Exception {
        var fuzhou = Map.of("title", "福州站", "address", "晋安区华林路", "adcode", 350111, "city", "福州市",
            "location", Map.of("lat", 26.1143, "lng", 119.3196));
        var nanping = Map.of("title", "南平市站", "adcode", 350702, "city", "南平市",
            "location", Map.of("lat", 26.62, "lng", 118.16));
        var badCode = Map.of("title", "外省地点", "adcode", 330111, "city", "福州市",
            "location", Map.of("lat", 26.11, "lng", 119.30));
        var badLocation = Map.of("title", "坐标异常", "adcode", 350111, "city", "福州市",
            "location", Map.of("lat", 91, "lng", 119.30));
        upstreamReply = json.writeValueAsString(Map.of("status", 0, "data", List.of(fuzhou, fuzhou, nanping, badCode, badLocation)));

        mvc.perform(get(PLACES).param("keyword", " 福州站&北广场 ").param("city", "福州"))
            .andExpect(status().isOk()).andExpect(jsonPath("$.data.items", hasSize(1)))
            .andExpect(jsonPath("$.data.items[0].name").value("福州站"))
            .andExpect(jsonPath("$.data.items[0].address").value("晋安区华林路"))
            .andExpect(jsonPath("$.data.items[0].latitude").value(26.1143))
            .andExpect(jsonPath("$.data.items[0].longitude").value(119.3196))
            .andExpect(jsonPath("$.data.items[0].adcode").doesNotExist());
        assertEquals(SUGGESTION, upstreamRequest.getPath());
        assertTrue(upstreamRequest.getRawQuery().contains("%26"));
        assertTrue(upstreamRequest.getQuery().contains("keyword=福州站&北广场&region=福州市&region_fix=1&"));
        verifyNoInteractions(db);
    }

    @Test void defaultsToFujianAndCapsResults() throws Exception {
        var places = new ArrayList<Map<String,Object>>();
        for (int index = 0; index < 20; index++) {
            places.add(Map.of("title", "地点" + index, "adcode", "350111",
                "location", Map.of("lat", 26.1143, "lng", 119.3196)));
        }
        upstreamReply = json.writeValueAsString(Map.of("status", 0, "data", places));
        mvc.perform(get(PLACES).param("keyword", "地点")).andExpect(status().isOk())
            .andExpect(jsonPath("$.data.items", hasSize(12)));
        assertTrue(upstreamRequest.getQuery().contains("&region=福建省&region_fix=1&"));
    }

    @Test void rejectsInvalidSearchAndKeepsProviderErrorsPrivate() throws Exception {
        mvc.perform(get(PLACES).param("keyword", " ")).andExpect(status().isBadRequest());
        mvc.perform(get(PLACES).param("keyword", "福".repeat(49))).andExpect(status().isBadRequest());
        mvc.perform(get(PLACES).param("keyword", "火车站").param("city", "北京")).andExpect(status().isBadRequest());
        assertNull(upstreamRequest);

        upstreamReply = json.writeValueAsString(Map.of("status", 121, "message", "provider rejects " + KEY));
        mvc.perform(get(PLACES).param("keyword", "火车站")).andExpect(status().isServiceUnavailable())
            .andExpect(jsonPath("$.code").value("UPSTREAM_UNAVAILABLE"))
            .andExpect(content().string(not(containsString(KEY))));
    }

    @Test void routesToCoordinatesWithoutLookingUpAScenicSpot() throws Exception {
        upstreamReply = """
            {"status":0,"result":{"routes":[
              {"distance":762,"duration":5,"polyline":[26.1,119.3,14300,19600],"steps":[]}
            ]}}
            """;
        mvc.perform(get(ROUTES).param("fromLatitude", "26.1").param("fromLongitude", "119.3")
                .param("toLatitude", "26.1143").param("toLongitude", "119.3196").param("mode", "DRIVING"))
            .andExpect(status().isOk()).andExpect(jsonPath("$.data.distanceMeters").value(762))
            .andExpect(jsonPath("$.data.target.latitude").value(26.1143))
            .andExpect(jsonPath("$.data.target.longitude").value(119.3196))
            .andExpect(jsonPath("$.data.target.id").doesNotExist());
        assertEquals(DIRECTION, upstreamRequest.getPath());
        assertTrue(upstreamRequest.getQuery().contains("from=26.100000,119.300000&to=26.114300,119.319600"));
        verifyNoInteractions(db);
    }

    @Test void rejectsInvalidDestinationBeforePlanningAndPreservesScenicSpotVisibility() throws Exception {
        mvc.perform(get(ROUTES).param("fromLatitude", "26.1").param("fromLongitude", "119.3"))
            .andExpect(status().isBadRequest());
        mvc.perform(get(ROUTES).param("fromLatitude", "26.1").param("fromLongitude", "119.3").param("toLatitude", "26.11"))
            .andExpect(status().isBadRequest());
        mvc.perform(get(ROUTES).param("fromLatitude", "26.1").param("fromLongitude", "119.3")
                .param("toLatitude", "26.11").param("toLongitude", "119.31").param("toSpotId", "8"))
            .andExpect(status().isBadRequest());
        mvc.perform(get(ROUTES).param("fromLatitude", "26.1").param("fromLongitude", "119.3")
                .param("toLatitude", "39.9").param("toLongitude", "116.4"))
            .andExpect(status().isBadRequest());
        verifyNoInteractions(db);

        when(db.queryForList(contains("status='PUBLISHED'"), eq(8L))).thenReturn(List.of());
        mvc.perform(get(ROUTES).param("fromLatitude", "26.1").param("fromLongitude", "119.3").param("toSpotId", "8"))
            .andExpect(status().isNotFound()).andExpect(jsonPath("$.code").value("NOT_FOUND"));
        verify(db).queryForList(contains("status='PUBLISHED'"), eq(8L));
        assertNull(upstreamRequest);
    }
}
