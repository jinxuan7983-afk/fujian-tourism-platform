package cn.fujian.tourism.common;

import java.time.LocalDateTime;
import org.springframework.stereotype.Component;

@Component
public class BusinessClock {
    public LocalDateTime now(){return Api.now();}
}
