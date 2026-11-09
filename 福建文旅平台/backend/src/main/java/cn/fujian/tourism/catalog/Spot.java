package cn.fujian.tourism.catalog;

import com.mybatisflex.annotation.*;
import java.math.BigDecimal;
import java.time.LocalDateTime;

@Table("scenic_spot")
public class Spot {
    @Id(keyType=KeyType.Auto) public Long id;
    public Long categoryId;
    public String name, city, address, summary, description, openHours, foodIntro;
    public BigDecimal latitude, longitude;
    public Long coverAssetId;
    public String galleryAssetIds, status;
    public LocalDateTime createdAt, updatedAt;
    public Integer version;
}
