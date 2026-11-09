package cn.fujian.tourism;

import org.springframework.boot.SpringApplication;
import org.springframework.boot.autoconfigure.SpringBootApplication;
import org.mybatis.spring.annotation.MapperScan;
import org.springframework.scheduling.annotation.EnableScheduling;

@SpringBootApplication
@EnableScheduling
@MapperScan("cn.fujian.tourism.catalog")
public class TourismApplication {
    public static void main(String[] args) { SpringApplication.run(TourismApplication.class, args); }
}
