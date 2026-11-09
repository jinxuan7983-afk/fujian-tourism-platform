package cn.fujian.tourism.common;

import java.util.*;
import org.slf4j.*;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.http.*;
import org.springframework.web.bind.MethodArgumentNotValidException;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.multipart.MaxUploadSizeExceededException;
import org.springframework.http.converter.HttpMessageNotReadableException;

@RestControllerAdvice
public class Errors {
    private static final Logger LOG=LoggerFactory.getLogger(Errors.class);
    @ExceptionHandler(Problem.class) ResponseEntity<Api> problem(Problem e) {
        return ResponseEntity.status(e.status).body(Api.response(e.code,e.getMessage(),null,e.details));
    }
    @ExceptionHandler(MethodArgumentNotValidException.class) ResponseEntity<Api> validation(MethodArgumentNotValidException e) {
        var fields=e.getBindingResult().getFieldErrors().stream().map(f->Map.of("field",f.getField(),"message",Objects.toString(f.getDefaultMessage(),"参数不正确"))).toList();
        return problem(new Problem(400,"INVALID_ARGUMENT","请检查表单输入",Map.of("fieldErrors",fields)));
    }
    @ExceptionHandler({HttpMessageNotReadableException.class,org.springframework.web.method.annotation.MethodArgumentTypeMismatchException.class,org.springframework.web.bind.MissingServletRequestParameterException.class,org.springframework.web.multipart.support.MissingServletRequestPartException.class})
    ResponseEntity<Api> bad(Exception e) { return problem(Problem.invalid("参数格式或字段不正确")); }
    @ExceptionHandler(MaxUploadSizeExceededException.class) ResponseEntity<Api> large(Exception e) { return problem(new Problem(413,"FILE_TOO_LARGE","文件超过大小限制：图片5MB、讲解音频20MB")); }
    // 未开放的HTTP方法同不存在的业务路由统一返回404，避免只读订单被错误识别为500故障。
    @ExceptionHandler({org.springframework.web.servlet.resource.NoResourceFoundException.class,org.springframework.web.HttpRequestMethodNotSupportedException.class})
    ResponseEntity<Api> notFound(Exception e) { return problem(Problem.missing()); }
    @ExceptionHandler(DataIntegrityViolationException.class) ResponseEntity<Api> duplicate(Exception e) { return problem(new Problem(409,"STATE_CONFLICT","名称重复或关联数据不符合约束，请刷新后重试")); }
    @ExceptionHandler(Exception.class) ResponseEntity<Api> unknown(Exception e) {
        LOG.error("请求失败 requestId={}",MDC.get("requestId"),e);
        return problem(new Problem(500,"INTERNAL_ERROR","处理失败，请保存追踪编号后重试"));
    }
}
