package cn.fujian.tourism.content;

import cn.fujian.tourism.catalog.CatalogService;
import cn.fujian.tourism.common.Problem;
import java.util.*;
import java.util.function.LongFunction;
import org.jsoup.Jsoup;
import org.jsoup.safety.*;
import org.springframework.stereotype.Component;

@Component
public class RichText {
    private static final Cleaner CLEANER=new Cleaner(new Safelist().addTags("p","br","strong","em","b","i","ul","ol","li","h2","h3","blockquote","img").addAttributes("img","data-asset-id","alt"));
    public record Body(String html,List<String> assetIds) {}
    public Body clean(String input) {
        var source=Jsoup.parseBodyFragment(input);
        for(var img:source.select("img")) {
            if(!img.hasAttr("data-asset-id"))throw Problem.invalid("正文图片须先上传到平台");
            img.attr("data-asset-id",Long.toString(CatalogService.id(img.attr("data-asset-id"))));
            img.removeAttr("src");img.removeAttr("srcset");
        }
        var doc=CLEANER.clean(source);doc.outputSettings().prettyPrint(false);
        var ids=new TreeSet<Long>();for(var img:doc.select("img"))ids.add(CatalogService.id(img.attr("data-asset-id")));
        if(doc.body().text().isBlank() && ids.isEmpty())throw Problem.invalid("请填写正文内容");
        String html=doc.body().html();if(html.length()>30000)throw Problem.invalid("正文最多30000个字符");
        return new Body(html,ids.stream().map(Object::toString).toList());
    }
    public String render(String html,LongFunction<String> links) {
        var doc=Jsoup.parseBodyFragment(html);doc.outputSettings().prettyPrint(false);
        for(var img:doc.select("img[data-asset-id]"))img.attr("src",links.apply(CatalogService.id(img.attr("data-asset-id"))));
        return doc.body().html();
    }
}
